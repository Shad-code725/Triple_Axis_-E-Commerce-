// Runs the schema migrations on a real PostgreSQL engine (PGlite) and checks the rules they claim.
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const dir = process.argv[2];
let passed = 0;
const failures = [];

function ok(name) { passed += 1; console.log('  ok  ' + name); }
function bad(name, why) { failures.push(name + ': ' + why); console.log('  FAIL ' + name + ' -> ' + why); }

async function expectOk(db, name, sql, params) {
  try { const r = await db.query(sql, params); ok(name); return r; }
  catch (e) { bad(name, e.message); return null; }
}
async function expectError(db, name, sql, params, re) {
  try { await db.query(sql, params); bad(name, 'expected an error but it succeeded'); }
  catch (e) { if (re.test(e.message)) ok(name); else bad(name, 'wrong error: ' + e.message); }
}
async function expectValue(db, name, sql, params, check) {
  try {
    const r = await db.query(sql, params);
    const v = r.rows[0];
    if (check(v)) ok(name); else bad(name, 'unexpected result ' + JSON.stringify(v));
  } catch (e) { bad(name, e.message); }
}

(async () => {
  const db = new PGlite();
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  for (const f of files) {
    try { await db.exec(fs.readFileSync(path.join(dir, f), 'utf8')); ok('load ' + f); }
    catch (e) { bad('load ' + f, e.message); console.log(failures.join('\n')); process.exit(1); }
  }

  // ---- identity
  const q = async (sql, p) => (await db.query(sql, p)).rows;
  await q("INSERT INTO identity.users (phone_e164, full_name) VALUES ('+250788000001','Seller Owner') RETURNING id");
  const shopperU = (await q("INSERT INTO identity.users (email, full_name) VALUES ('Shopper@Example.com','Shopper') RETURNING id"))[0].id;
  const entU = (await q("INSERT INTO identity.users (phone_e164, full_name) VALUES ('+250788000003','Procurement') RETURNING id"))[0].id;
  const officerU = (await q("INSERT INTO identity.users (phone_e164, full_name) VALUES ('+250788000004','Officer') RETURNING id"))[0].id;
  await expectError(db, 'user needs a phone or email', "INSERT INTO identity.users (full_name) VALUES ('Nobody')", [], /check/i);
  await expectError(db, 'email unique ignoring case', "INSERT INTO identity.users (email, full_name) VALUES ('shopper@example.com','Dup')", [], /duplicate key/i);
  const sellerO = (await q("INSERT INTO identity.organisations (kind, is_seller, seller_tier, legal_name) VALUES ('business', true, 'starter', 'Kigali Wholesale Ltd') RETURNING id"))[0].id;
  const supplier2 = (await q("INSERT INTO identity.organisations (kind, is_seller, seller_tier, legal_name) VALUES ('business', true, 'growth', 'Remera Supplies Ltd') RETURNING id"))[0].id;
  const buyerO = (await q("INSERT INTO identity.organisations (kind, legal_name) VALUES ('business', 'Nyamirambo Mini Market') RETURNING id"))[0].id;
  const entO = (await q("INSERT INTO identity.organisations (kind, legal_name) VALUES ('enterprise', 'Hotel Des Collines Group') RETURNING id"))[0].id;
  await expectError(db, 'seller flag needs a tier', "INSERT INTO identity.organisations (kind, is_seller, legal_name) VALUES ('business', true, 'X')", [], /check/i);
  await q("INSERT INTO identity.staff_roles (user_id, role) VALUES ($1, 'verification_officer')", [officerU]);
  await expectError(db, 'rejected case needs a reason',
    "INSERT INTO identity.verification_cases (organisation_id, level, status, due_at, decided_at, decided_by) VALUES ($1,'full','rejected', now(), now(), $2)", [sellerO, officerU], /written reason/i);
  await expectOk(db, 'pending case accepted',
    "INSERT INTO identity.verification_cases (organisation_id, level, due_at) VALUES ($1,'full', now() + interval '1 day')", [sellerO]);
  await expectOk(db, 'consent stored', "INSERT INTO identity.consents (user_id, purpose, policy_version, granted) VALUES ($1,'terms','2026-12',true)", [shopperU]);
  await expectError(db, 'consent is append-only', "UPDATE identity.consents SET granted = false", [], /append-only/);
  await q("INSERT INTO identity.trust_events (subject_type, subject_id, event_type, weight, occurred_at) VALUES ('organisation',$1,'verified',50, now())", [sellerO]);
  await q("INSERT INTO identity.trust_events (subject_type, subject_id, event_type, weight, occurred_at) VALUES ('organisation',$1,'on_time_delivery',40, now() - interval '180 days')", [sellerO]);
  await expectValue(db, 'trust score halves after one half-life (50 + 40/2 = 70)',
    "SELECT identity.compute_trust_score('organisation', $1) AS s", [sellerO], v => v.s === 70);

  // ---- catalog
  const cat = (await q("INSERT INTO catalog.categories (slug, name) VALUES ('staples','Staples') RETURNING id"))[0].id;
  const prod = (await q("INSERT INTO catalog.products (seller_org_id, category_id, title, description, channels) VALUES ($1,$2,'Rice 25kg','Long grain rice, 25 kg sack', ARRAY['b2c','b2b']) RETURNING id", [sellerO, cat]))[0].id;
  await expectError(db, 'channel list rejects unknown channel', "INSERT INTO catalog.products (seller_org_id, category_id, title, channels) VALUES ($1,$2,'Bad', ARRAY['b2x'])", [sellerO, cat], /check/i);
  const variant = (await q("INSERT INTO catalog.variants (product_id, sku) VALUES ($1,'RICE-25') RETURNING id", [prod]))[0].id;
  await q("INSERT INTO catalog.stock_items (variant_id, on_hand) VALUES ($1, 10)", [variant]);
  await expectValue(db, 'full-text search finds the product',
    "SELECT count(*)::int AS n FROM catalog.products WHERE search @@ to_tsquery('simple','rice')", [], v => v.n === 1);
  await q("INSERT INTO catalog.price_rules (variant_id, channel, min_qty, unit_price) VALUES ($1,'b2b',1,1000),($1,'b2b',10,900)", [variant]);
  await q("INSERT INTO catalog.price_rules (variant_id, channel, buyer_org_id, min_qty, unit_price) VALUES ($1,'b2b',$2,1,850)", [variant, buyerO]);
  const priceSql = `SELECT unit_price FROM catalog.price_rules
    WHERE variant_id = $1 AND channel = 'b2b' AND min_qty <= $2
      AND (buyer_org_id = $3 OR buyer_org_id IS NULL)
      AND valid_from <= now() AND (valid_to IS NULL OR valid_to > now())
    ORDER BY (buyer_org_id IS NOT NULL) DESC, min_qty DESC LIMIT 1`;
  await expectValue(db, 'price lookup: buyer-specific price wins', priceSql, [variant, 12, buyerO], v => Number(v.unit_price) === 850);
  await expectValue(db, 'price lookup: tier break for an ordinary buyer', priceSql, [variant, 12, shopperU], v => Number(v.unit_price) === 900);
  await expectValue(db, 'price lookup: list price below the break', priceSql, [variant, 3, shopperU], v => Number(v.unit_price) === 1000);
  const orderIdA = '11111111-1111-1111-1111-111111111111';
  const orderIdB = '22222222-2222-2222-2222-222222222222';
  const resA = (await q("SELECT catalog.reserve_stock($1,$2,4) AS id", [variant, orderIdA]))[0].id;
  await expectError(db, 'reserve more than available fails', "SELECT catalog.reserve_stock($1,$2,7)", [variant, orderIdB], /insufficient stock/);
  const resB = (await q("SELECT catalog.reserve_stock($1,$2,6) AS id", [variant, orderIdB]))[0].id;
  await expectError(db, 'cannot reserve once everything is held', "SELECT catalog.reserve_stock($1,$2,1)", [variant, orderIdB], /insufficient stock/);
  await q("SELECT catalog.commit_reservation($1)", [resA]);
  await q("SELECT catalog.release_reservation($1)", [resB]);
  await expectValue(db, 'stock after commit 4 and release 6: on_hand 6, reserved 0',
    "SELECT on_hand, reserved FROM catalog.stock_items WHERE variant_id = $1", [variant], v => v.on_hand === 6 && v.reserved === 0);
  await expectValue(db, 'sale recorded as a movement of -4',
    "SELECT delta FROM catalog.stock_movements WHERE variant_id = $1", [variant], v => v.delta === -4);
  await expectError(db, 'stock movements are append-only', "DELETE FROM catalog.stock_movements", [], /append-only/);

  // ---- orders
  const co = (await q("INSERT INTO orders.checkouts (buyer_user_id, channel, total_amount) VALUES ($1,'b2c',5000) RETURNING id", [shopperU]))[0].id;
  const ord = (await q("INSERT INTO orders.orders (checkout_id, channel, buyer_user_id, seller_org_id, subtotal, delivery_fee, total) VALUES ($1,'b2c',$2,$3,4500,500,5000) RETURNING id, reference", [co, shopperU, sellerO]))[0];
  await expectValue(db, 'order gets a readable reference', "SELECT reference FROM orders.orders WHERE id = $1", [ord.id], v => /^ORD-\d{8}$/.test(v.reference));
  await expectError(db, 'order total must add up',
    "INSERT INTO orders.orders (channel, buyer_user_id, seller_org_id, subtotal, delivery_fee, total) VALUES ('b2c',$1,$2,4500,500,9999)", [shopperU, sellerO], /check/i);
  await expectOk(db, 'tax-exclusive order adds tax to total',
    "INSERT INTO orders.orders (channel, buyer_user_id, seller_org_id, prices_include_tax, subtotal, tax_total, total) VALUES ('b2b',$1,$2,false,10000,1800,11800)", [shopperU, sellerO]);
  await expectError(db, 'illegal move placed -> shipped', "UPDATE orders.orders SET status = 'shipped' WHERE id = $1", [ord.id], /illegal order transition/);
  for (const s of ['paid', 'accepted', 'packed', 'shipped', 'delivered', 'completed']) {
    await expectOk(db, 'order moves to ' + s, "UPDATE orders.orders SET status = $2 WHERE id = $1", [ord.id, s]);
  }
  await expectError(db, 'completed order cannot go back to paid', "UPDATE orders.orders SET status = 'paid' WHERE id = $1", [ord.id], /illegal order transition/);
  await expectValue(db, 'six status moves are in the history', "SELECT count(*)::int AS n FROM orders.order_status_history WHERE order_id = $1", [ord.id], v => v.n === 6);
  const credit = (await q("INSERT INTO orders.orders (channel, buyer_user_id, buyer_org_id, seller_org_id, payment_terms, subtotal, total) VALUES ('b2b',$1,$2,$3,'net_14',20000,20000) RETURNING id", [shopperU, buyerO, sellerO]))[0].id;
  await expectOk(db, 'credit-term order may skip payment: placed -> accepted', "UPDATE orders.orders SET status = 'accepted' WHERE id = $1", [credit]);
  const prepaid = (await q("INSERT INTO orders.orders (channel, buyer_user_id, seller_org_id, subtotal, total) VALUES ('b2c',$1,$2,100,100) RETURNING id", [shopperU, sellerO]))[0].id;
  await expectError(db, 'prepaid order cannot skip payment', "UPDATE orders.orders SET status = 'accepted' WHERE id = $1", [prepaid], /illegal order transition/);
  await q("INSERT INTO orders.order_lines (order_id, variant_id, title, sku, qty, unit_price, line_total) VALUES ($1,$2,'Rice 25kg','RICE-25',1,4500,4500)", [ord.id, variant]);
  await expectError(db, 'order lines are append-only', "UPDATE orders.order_lines SET qty = 2", [], /append-only/);
  await expectError(db, 'courier shipment needs a courier name', "INSERT INTO orders.shipments (order_id, mode) VALUES ($1,'courier')", [ord.id], /check/i);
  await expectError(db, 'review rating limited to 1-5', "INSERT INTO orders.reviews (order_id, author_id, rating) VALUES ($1,$2,6)", [ord.id, shopperU], /check/i);

  // ---- payments
  await expectOk(db, 'payment request stored', "INSERT INTO payments.payments (checkout_id, idempotency_key, payer_msisdn_enc, amount) VALUES ($1,'k-1','\\x00',5000)", [co]);
  await expectError(db, 'same idempotency key cannot create a second payment', "INSERT INTO payments.payments (checkout_id, idempotency_key, payer_msisdn_enc, amount) VALUES ($1,'k-1','\\x00',5000)", [co], /duplicate key/i);
  await expectError(db, 'succeeded payment needs a confirmation time', "UPDATE payments.payments SET status = 'succeeded'", [], /check/i);
  const sellerAcct = (await q("INSERT INTO payments.ledger_accounts (code, owner_type, owner_id, name) VALUES ('SELLER_PAYABLE:' || $2::text,'seller',$1,'Seller payable') RETURNING id", [sellerO, sellerO]))[0].id;
  await expectOk(db, 'post_sale writes a balanced transaction', "SELECT payments.post_sale($1,$2,10000,800)", [ord.id, sellerAcct]);
  const balances = await q("SELECT code, credit_balance::int AS b FROM payments.account_balances ORDER BY code");
  const bal = Object.fromEntries(balances.map(r => [r.code.startsWith('SELLER') ? 'SELLER' : r.code, r.b]));
  if (bal.MOMO_COLLECTIONS === -10000 && bal.SELLER === 9200 && bal.COMMISSION_REVENUE === 800) ok('balances: cash -10000, seller 9200, commission 800'); else bad('balances', JSON.stringify(bal));
  await expectError(db, 'ledger is append-only', "DELETE FROM payments.ledger_entries", [], /append-only/);
  const cash = (await q("SELECT id FROM payments.ledger_accounts WHERE code = 'MOMO_COLLECTIONS'"))[0].id;
  await db.query('BEGIN');
  await db.query("INSERT INTO payments.ledger_entries (txn_id, account_id, direction, amount) VALUES (gen_random_uuid(), $1, 'debit', 500)", [cash]);
  try { await db.query('COMMIT'); bad('unbalanced transaction is refused at commit', 'commit succeeded'); }
  catch (e) { if (/not balanced/.test(e.message)) ok('unbalanced transaction is refused at commit'); else bad('unbalanced transaction is refused at commit', e.message); }
  try { await db.query('ROLLBACK'); } catch { /* already rolled back */ }
  await expectOk(db, 'invoice stored', "INSERT INTO payments.invoices (number, order_id, seller_org_id, buyer_user_id, subtotal, tax_total, total) VALUES ('INV-000001',$1,$2,$3,4500,686,5000)", [ord.id, sellerO, shopperU]);
  await expectError(db, 'invoices are append-only', "UPDATE payments.invoices SET total = 1", [], /append-only/);

  // ---- rfq
  const lineRfq = (await q(`INSERT INTO rfq.rfqs (enterprise_org_id, created_by, title, mode, status, opens_at, scheduled_closes_at, closes_at)
     VALUES ($1,$2,'Linen supply','open','open', now() - interval '1 hour', now() + interval '1 hour', now() + interval '1 hour') RETURNING id, reference`, [entO, entU]))[0];
  const rid = lineRfq.id;
  await expectValue(db, 'RFQ gets a readable reference', "SELECT reference FROM rfq.rfqs WHERE id = $1", [rid], v => /^RFQ-\d{6}$/.test(v.reference));
  await expectError(db, 'an open RFQ needs its dates',
    "INSERT INTO rfq.rfqs (enterprise_org_id, created_by, title, status) VALUES ($1,$2,'No dates','open')", [entO, entU], /check/i);
  const bidSql = "INSERT INTO rfq.bids (rfq_id, supplier_org_id, submitted_by, total_price, lead_time_days, valid_until, idempotency_key) VALUES ($1,$2,$3,$4,7, current_date + 30, $5)";
  await expectOk(db, 'first bid accepted', bidSql, [rid, supplier2, entU, 1000000, 'b1']);
  await expectError(db, 'a 0.5% improvement is below the 1% minimum decrement', bidSql, [rid, supplier2, entU, 995000, 'b2'], /below your previous bid/);
  await expectOk(db, 'a 2% improvement is accepted', bidSql, [rid, supplier2, entU, 980000, 'b3']);
  await expectOk(db, 'second supplier bids lower', bidSql, [rid, sellerO, entU, 970000, 'b4']);
  await expectError(db, 'repeating an idempotency key is rejected', bidSql, [rid, sellerO, entU, 900000, 'b4'], /duplicate key/i);
  const ranks = await q("SELECT supplier_org_id, position::int AS p FROM rfq.bid_ranking WHERE rfq_id = $1 ORDER BY position", [rid]);
  if (ranks.length === 2 && ranks[0].supplier_org_id === sellerO && ranks[0].p === 1 && ranks[1].p === 2) ok('ranking: lowest total is rank 1'); else bad('ranking', JSON.stringify(ranks));
  await q("UPDATE rfq.rfqs SET scheduled_closes_at = now() + interval '60 seconds', closes_at = now() + interval '60 seconds' WHERE id = $1", [rid]);
  await expectOk(db, 'bid inside the final window accepted', bidSql, [rid, sellerO, entU, 950000, 'b5']);
  await expectValue(db, 'anti-sniping extends the end time by about 2 minutes',
    "SELECT extract(epoch FROM (closes_at - now()))::int AS s FROM rfq.rfqs WHERE id = $1", [rid], v => v.s > 150 && v.s <= 190);
  // Cap bites: scheduled end was 1780 s ago, so the cap (scheduled + 1800 s) is 20 s from now.
  await q("UPDATE rfq.rfqs SET scheduled_closes_at = now() - interval '1780 seconds', closes_at = now() + interval '10 seconds' WHERE id = $1", [rid]);
  await expectOk(db, 'bid near the cap accepted', bidSql, [rid, sellerO, entU, 900000, 'b6']);
  await expectValue(db, 'extension stops at the cap (about 20 s, not 130 s)',
    "SELECT extract(epoch FROM (closes_at - now()))::int AS s FROM rfq.rfqs WHERE id = $1", [rid], v => v.s >= 10 && v.s <= 21);
  // Cap already passed: the end time must not move earlier.
  await q("UPDATE rfq.rfqs SET scheduled_closes_at = now() - interval '1900 seconds', closes_at = now() + interval '60 seconds' WHERE id = $1", [rid]);
  await expectOk(db, 'bid after the cap accepted', bidSql, [rid, sellerO, entU, 850000, 'b6b']);
  await expectValue(db, 'end time is never shortened by the cap',
    "SELECT extract(epoch FROM (closes_at - now()))::int AS s FROM rfq.rfqs WHERE id = $1", [rid], v => v.s >= 50 && v.s <= 61);
  await q("UPDATE rfq.rfqs SET closes_at = now() - interval '1 second' WHERE id = $1", [rid]);
  await expectError(db, 'no bids after the end time', bidSql, [rid, supplier2, entU, 100000, 'b7'], /auction is not open/);
  await expectError(db, 'bids cannot be deleted', "DELETE FROM rfq.bids", [], /cannot be deleted/);
  await expectError(db, 'bid price cannot be edited', "UPDATE rfq.bids SET total_price = 1", [], /only the bid status may change/);
  await expectOk(db, 'bid status can change', "UPDATE rfq.bids SET status = 'disqualified' WHERE idempotency_key = 'b6'", []);
  const bidId = (await q("SELECT id FROM rfq.bids WHERE idempotency_key = 'b4'"))[0].id;
  const award = (await q("INSERT INTO rfq.awards (rfq_id, supplier_org_id, bid_id, total, justification, awarded_by) VALUES ($1,$2,$3,970000,'Lowest compliant bid',$4) RETURNING id", [rid, sellerO, bidId, entU]))[0].id;
  await expectOk(db, 'purchase order issued with a reference', "INSERT INTO rfq.purchase_orders (award_id, respond_by) VALUES ($1, now() + interval '2 days')", [award]);
  await expectError(db, 'awards are append-only', "UPDATE rfq.awards SET total = 1", [], /append-only/);

  // ---- platform
  for (const a of ['order.paid', 'order.shipped', 'rfq.awarded']) {
    await q("INSERT INTO platform.audit_log (actor_user_id, action, subject_type, details) VALUES ($1,$2,'order','{}')", [officerU, a]);
  }
  await expectValue(db, 'audit hash chain is intact', "SELECT platform.audit_first_break() AS b", [], v => v.b === null);
  await expectValue(db, 'each audit row links to the previous hash',
    "SELECT count(*)::int AS n FROM platform.audit_log a JOIN platform.audit_log p ON p.id = a.id - 1 WHERE a.prev_hash = p.row_hash", [], v => v.n === 2);
  await expectError(db, 'audit log cannot be edited', "UPDATE platform.audit_log SET action = 'x'", [], /append-only/);
  await expectError(db, 'audit log cannot be deleted', "DELETE FROM platform.audit_log", [], /append-only/);
  // 09_audit_hash.sql: the check recomputes each row's hash (NFR-SEC-06, TC-NFR-SEC-06).
  await db.exec("SET TimeZone = 'Africa/Kigali'");
  await expectValue(db, 'audit hashes do not depend on the session time zone', "SELECT platform.audit_first_break() AS b", [], v => v.b === null);
  await db.exec("RESET TimeZone");
  await q("INSERT INTO platform.audit_log (occurred_at, action, subject_type) VALUES ('2020-01-01T00:00:00Z', 'order.backdated', 'order')");
  await expectValue(db, 'an audit row cannot be backdated',
    "SELECT occurred_at > now() - interval '1 minute' AS fresh FROM platform.audit_log WHERE action = 'order.backdated'", [], v => v.fresh === true);
  // Tamper as the table owner could, bypassing the append-only trigger, and change content only.
  const second = (await q("SELECT id FROM platform.audit_log ORDER BY id OFFSET 1 LIMIT 1"))[0].id;
  await db.exec(`ALTER TABLE platform.audit_log DISABLE TRIGGER audit_append_only;
    UPDATE platform.audit_log SET details = '{"amount": 999999}' WHERE id = ${second};
    ALTER TABLE platform.audit_log ENABLE TRIGGER audit_append_only;`);
  await expectValue(db, 'a changed audit row breaks the chain check, which names it', "SELECT platform.audit_first_break() AS b", [], v => String(v.b) === String(second));
  // 16_audit_retention.sql: rows are kept at least 24 months (FR-PLT-45, TC-PLT-45, SRS 9.3); there is no purge path.
  await db.exec(`ALTER TABLE platform.audit_log DISABLE TRIGGER audit_append_only;
    UPDATE platform.audit_log SET occurred_at = now() - interval '23 months' WHERE id = ${second};
    ALTER TABLE platform.audit_log ENABLE TRIGGER audit_append_only;`);
  await expectError(db, 'an audit row 23 months old cannot be deleted', 'DELETE FROM platform.audit_log WHERE id = $1', [second], /append-only/);
  await expectError(db, 'the audit log cannot be truncated, even by its owner', 'TRUNCATE platform.audit_log', [], /append-only/);
  await expectValue(db, 'no application role may delete or truncate audit rows',
    `SELECT bool_or(has_table_privilege(r, 'platform.audit_log', 'DELETE') OR has_table_privilege(r, 'platform.audit_log', 'TRUNCATE')) AS any
       FROM unnest(ARRAY['app_user', 'app_public', 'app_service']) AS r`, [], v => v.any === false);
  await expectValue(db, 'no database function deletes or truncates audit rows',
    `SELECT count(*)::int AS n FROM pg_proc WHERE prosrc ~* '(delete\\s+from|truncate)[^;]*audit_log'`, [], v => v.n === 0);
  await expectOk(db, 'outbox event written', "INSERT INTO platform.outbox (aggregate_type, aggregate_id, event_type, payload) VALUES ('order',$1,'order.paid','{}')", [ord.id]);
  await expectValue(db, 'settings seeded', "SELECT count(*)::int AS n FROM platform.settings", [], v => v.n === 9); // 7 from the spec, plus the required documents (migration 13) and the image limit (migration 17)

  // ---- accounts (10_accounts.sql, ADR 0007)
  await expectOk(db, 'the 18+ declaration is a consent purpose', "INSERT INTO identity.consents (user_id, purpose, policy_version, granted) VALUES ($1,'age_18','2026-12',true)", [officerU]);
  await expectError(db, 'an unknown consent purpose is refused', "INSERT INTO identity.consents (user_id, purpose, policy_version, granted) VALUES ($1,'birth_date','2026-12',true)", [officerU], /consents_purpose_check/);
  await expectOk(db, 'an authenticator factor is stored encrypted', "INSERT INTO identity.mfa_factors (user_id, secret_cipher) VALUES ($1, '\\x0102')", [officerU]);
  await expectError(db, 'one authenticator factor per user', "INSERT INTO identity.mfa_factors (user_id, secret_cipher) VALUES ($1, '\\x03')", [officerU], /duplicate key/);
  await expectError(db, 'only TOTP factors', "INSERT INTO identity.mfa_factors (user_id, kind, secret_cipher) VALUES ($1, 'sms', '\\x03')", [entU], /check constraint/);
  await expectError(db, 'a recovery code is stored once per user', "INSERT INTO identity.mfa_recovery_codes (user_id, code_hash) VALUES ($1,'h'), ($1,'h')", [officerU], /duplicate key/);

  // ---- contact changes (11_contact_change.sql)
  await q("UPDATE identity.users SET phone_verified_at = now() WHERE id = $1", [entU]);
  await q("UPDATE identity.users SET full_name = 'Procurement Lead' WHERE id = $1", [entU]);
  await expectValue(db, 'other changes keep a verified phone', "SELECT phone_verified_at IS NOT NULL AS v FROM identity.users WHERE id = $1", [entU], v => v.v === true);
  await q("UPDATE identity.users SET phone_e164 = phone_e164 WHERE id = $1", [entU]);
  await expectValue(db, 'writing the same number keeps it verified', "SELECT phone_verified_at IS NOT NULL AS v FROM identity.users WHERE id = $1", [entU], v => v.v === true);
  await q("UPDATE identity.users SET phone_e164 = '+250788009999' WHERE id = $1", [entU]);
  await expectValue(db, 'a new phone number is no longer verified', "SELECT phone_verified_at IS NULL AS v FROM identity.users WHERE id = $1", [entU], v => v.v === true);

  // ---- organisations and members (12_organisations.sql)
  await expectError(db, 'an enterprise cannot hold a seller role', "INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ($1,$2,'stock_clerk')", [entO, officerU], /does not fit/);
  await expectError(db, 'a buying business cannot hold an enterprise role', "INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ($1,$2,'approver')", [buyerO, officerU], /does not fit/);
  await expectError(db, 'a buying business has no manager', "INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ($1,$2,'manager')", [buyerO, officerU], /does not fit/);
  await expectOk(db, 'a seller may hold the buying roles', "INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ($1,$2,'accountant')", [sellerO, officerU]);
  await expectError(db, 'a role change is checked too', "UPDATE identity.memberships SET role = 'approver' WHERE organisation_id = $1 AND user_id = $2", [sellerO, officerU], /does not fit/);


  // ---- verification, documents and suspension (13_verification.sql, ADR 0008)
  const adminU = (await q("INSERT INTO identity.users (phone_e164, full_name) VALUES ('+250788000005','Admin') RETURNING id"))[0].id;
  await q("INSERT INTO identity.staff_roles (user_id, role) VALUES ($1, 'admin')", [adminU]);
  const vSeller = (await q("INSERT INTO identity.organisations (kind, is_seller, seller_tier, legal_name) VALUES ('business', true, 'starter', 'Verify Seller Ltd') RETURNING id"))[0].id;
  const vBuyer = (await q("INSERT INTO identity.organisations (kind, legal_name) VALUES ('business', 'Verify Buyer Ltd') RETURNING id"))[0].id;
  const orgStatus = async (id) => (await q("SELECT verification_status AS s FROM identity.organisations WHERE id = $1", [id]))[0].s;
  await expectError(db, 'a seller is verified at the full level', "INSERT INTO identity.verification_cases (organisation_id, level) VALUES ($1, 'basic')", [vSeller], /does not fit/);
  await expectError(db, 'a business buyer is verified at the basic level', "INSERT INTO identity.verification_cases (organisation_id, level) VALUES ($1, 'full')", [vBuyer], /does not fit/);
  const vCase = (await q("INSERT INTO identity.verification_cases (organisation_id, level) VALUES ($1, 'full') RETURNING id, due_at - submitted_at AS sla", [vSeller]))[0];
  await expectValue(db, 'the due time is the service level from settings (24 h)', "SELECT $1::interval = interval '24 hours' AS ok", [vCase.sla], v => v.ok === true);
  if ((await orgStatus(vSeller)) === 'pending') ok('organisation status is pending after submit'); else bad('organisation status is pending after submit', await orgStatus(vSeller));
  await expectError(db, 'one open case per organisation', "INSERT INTO identity.verification_cases (organisation_id, level) VALUES ($1, 'full')", [vSeller], /pending|duplicate key/);
  await expectError(db, 'only a verification officer decides', "UPDATE identity.verification_cases SET status = 'rejected', decision_reason = 'x', decided_by = $2 WHERE id = $1", [vCase.id, adminU], /only a verification officer/);
  await expectError(db, 'asking for information needs a reason', "UPDATE identity.verification_cases SET status = 'needs_info', decided_by = $2 WHERE id = $1", [vCase.id, officerU], /written reason/);
  await expectError(db, 'approval needs every required document', "UPDATE identity.verification_cases SET status = 'approved', decided_by = $2 WHERE id = $1", [vCase.id, officerU], /missing registration, tin, owner_id, premises_photo, shop_location/);
  await expectOk(db, 'an officer asks for more information', "UPDATE identity.verification_cases SET status = 'needs_info', decided_by = $2, decision_reason = 'Upload a clearer owner ID.' WHERE id = $1", [vCase.id, officerU]);
  await expectError(db, 'an upload starts quarantined', "INSERT INTO identity.documents (case_id, doc_type, storage_key, sha256, scan_status) VALUES ($1, 'tin', 'k', 'h', 'clean')", [vCase.id], /starts quarantined/);
  const docs = {};
  for (const t of ['registration', 'tin', 'owner_id', 'premises_photo']) {
    docs[t] = (await q("INSERT INTO identity.documents (case_id, doc_type, storage_key, sha256) VALUES ($1, $2, 'quarantine/' || $2, 'h') RETURNING id", [vCase.id, t]))[0].id;
  }
  await expectError(db, 'a clean document must be encrypted', "UPDATE identity.documents SET scan_status = 'clean', checked_at = now() WHERE id = $1", [docs.tin], /documents_clean_is_encrypted/);
  await expectError(db, 'a refused document must say why', "UPDATE identity.documents SET scan_status = 'refused', checked_at = now() WHERE id = $1", [docs.tin], /documents_refusal_explained/);
  for (const t of Object.keys(docs)) {
    await q("UPDATE identity.documents SET scan_status = 'clean', checked_at = now(), data_key_enc = '\\x01', key_version = 1, storage_key = 'documents/' || id WHERE id = $1", [docs[t]]);
  }
  await expectError(db, 'a checked document cannot change', "UPDATE identity.documents SET storage_key = 'elsewhere' WHERE id = $1", [docs.tin], /cannot change/);
  await expectValue(db, 'a quarantined upload does not count; the shop location is still missing', 'SELECT identity.missing_documents($1) AS m', [vCase.id], v => JSON.stringify(v.m) === '["shop_location"]');
  await expectError(db, 'a case waiting for information cannot be approved before resubmission', "UPDATE identity.verification_cases SET status = 'approved', decided_by = $2 WHERE id = $1", [vCase.id, officerU], /cannot go from needs_info to approved/);
  await q("UPDATE identity.organisations SET district = 'Gasabo', sector = 'Remera' WHERE id = $1", [vSeller]);
  await q("UPDATE identity.verification_cases SET status = 'pending' WHERE id = $1", [vCase.id]);
  await expectValue(db, 'resubmission clears the request and restarts the clock', 'SELECT decided_by IS NULL AND decision_reason IS NULL AND due_at > now() + interval \'23 hours\' AS ok FROM identity.verification_cases WHERE id = $1', [vCase.id], v => v.ok === true);
  await expectOk(db, 'an officer approves a complete case', "UPDATE identity.verification_cases SET status = 'approved', decided_by = $2 WHERE id = $1", [vCase.id, officerU]);
  await expectValue(db, 'approval stores the officer and the time (TC-PLT-07)', 'SELECT decided_by = $2 AND decided_at IS NOT NULL AS ok FROM identity.verification_cases WHERE id = $1', [vCase.id, officerU], v => v.ok === true);
  if ((await orgStatus(vSeller)) === 'verified') ok('approval makes the organisation verified'); else bad('approval makes the organisation verified', await orgStatus(vSeller));
  await expectError(db, 'a decided case never changes', "UPDATE identity.verification_cases SET status = 'rejected', decision_reason = 'x', decided_by = $2 WHERE id = $1", [vCase.id, officerU], /decided case cannot change/);
  await expectError(db, 'no documents join a decided case', "INSERT INTO identity.documents (case_id, doc_type, storage_key, sha256) VALUES ($1, 'tin', 'k', 'h')", [vCase.id], /open case only/);
  await expectValue(db, 'the case history lists every step', 'SELECT string_agg(action, \',\' ORDER BY id) AS a FROM identity.verification_case_events WHERE case_id = $1', [vCase.id], v => v.a === 'submitted,info_requested,resubmitted,approved');
  await expectError(db, 'case history is append-only', 'DELETE FROM identity.verification_case_events WHERE case_id = $1', [vCase.id], /append-only/);
  await expectError(db, 'a verified organisation cannot open another case', "INSERT INTO identity.verification_cases (organisation_id, level) VALUES ($1, 'full')", [vSeller], /while the organisation is verified/);

  // Suspension (FR-PLT-13): admins only, with a reason; restore returns to the status before.
  await expectError(db, 'only an admin suspends', 'SELECT identity.suspend_organisation($1, $2, $3)', [vSeller, 'Fraud report', officerU], /only an admin/);
  await expectError(db, 'a suspension needs a reason', 'SELECT identity.suspend_organisation($1, $2, $3)', [vSeller, '  ', adminU], /written reason/);
  await expectError(db, 'a suspended status must be recorded with its reason', "UPDATE identity.organisations SET verification_status = 'suspended' WHERE id = $1", [vSeller], /organisations_suspension_recorded/);
  await expectValue(db, 'an admin suspends an organisation', 'SELECT identity.suspend_organisation($1, $2, $3) AS done', [vSeller, 'Fraud report under review', adminU], v => v.done === true);
  await expectValue(db, 'suspending twice changes nothing', 'SELECT identity.suspend_organisation($1, $2, $3) AS done', [vSeller, 'again', adminU], v => v.done === false);
  await expectValue(db, 'a suspended organisation remembers its status', "SELECT verification_status || '/' || status_before_suspension AS s FROM identity.organisations WHERE id = $1", [vSeller], v => v.s === 'suspended/verified');
  await expectValue(db, 'a suspended seller fails the verification lock', 'SELECT platform.org_is_verified_seller($1) AS v', [vSeller], v => v.v === false);
  await expectValue(db, 'an admin restores the organisation', 'SELECT identity.restore_organisation($1, $2, $3) AS done', [vSeller, 'Report not upheld', adminU], v => v.done === true);
  await expectValue(db, 'restore returns to verified and clears the suspension', "SELECT verification_status || coalesce(suspension_reason, '') AS s FROM identity.organisations WHERE id = $1", [vSeller], v => v.s === 'verified');
  const rejCase = (await q("INSERT INTO identity.verification_cases (organisation_id, level) VALUES ($1, 'basic') RETURNING id", [vBuyer]))[0].id;
  await q('SELECT identity.suspend_organisation($1, $2, $3)', [vBuyer, 'Payment dispute', adminU]);
  await expectOk(db, 'an officer decides a case while the organisation is suspended', "UPDATE identity.verification_cases SET status = 'rejected', decision_reason = 'TIN does not match', decided_by = $2 WHERE id = $1", [rejCase, officerU]);
  await expectValue(db, 'a decision while suspended waits for the restore', "SELECT verification_status || '/' || status_before_suspension AS s FROM identity.organisations WHERE id = $1", [vBuyer], v => v.s === 'suspended/rejected');
  await expectError(db, 'a suspended organisation cannot open a case', "INSERT INTO identity.verification_cases (organisation_id, level) VALUES ($1, 'basic')", [vBuyer], /while the organisation is suspended/);
  await q('SELECT identity.restore_organisation($1, $2, $3)', [vBuyer, 'Dispute settled', adminU]);
  await expectOk(db, 'a rejected organisation may open a new case', "INSERT INTO identity.verification_cases (organisation_id, level) VALUES ($1, 'basic')", [vBuyer]);
  await expectError(db, 'an admin cannot suspend their own account', 'SELECT identity.suspend_user($1, $2, $1)', [adminU, 'test'], /their own account/);
  await q('SELECT identity.suspend_user($1, $2, $3)', [shopperU, 'Abusive messages to sellers', adminU]);
  await expectValue(db, 'an admin suspends a person, with the reason', 'SELECT status, suspension_reason AS r FROM identity.users WHERE id = $1', [shopperU], v => v.status === 'suspended' && v.r === 'Abusive messages to sellers');
  await q('SELECT identity.restore_user($1, $2, $3)', [shopperU, 'Apology accepted', adminU]);
  await expectValue(db, 'and restores them', "SELECT status || coalesce(suspension_reason, '') AS s FROM identity.users WHERE id = $1", [shopperU], v => v.s === 'active');
  await expectValue(db, 'every suspension and restore is kept with its reason', "SELECT count(*)::int AS n FROM identity.suspensions WHERE reason <> ''", [], v => v.n === 6);
  await expectError(db, 'the suspension history is append-only', 'UPDATE identity.suspensions SET reason = $1', ['changed'], /append-only/);

  // ---- catalogue rules (17_catalogue.sql, ADR 0009; FR-PLT-14, FR-PLT-16, TC-PLT-14, TC-PLT-16)
  const attrs = JSON.stringify([{ key: 'voltage', label: 'Voltage', type: 'number' }, { key: 'power_source', label: 'Power source', type: 'choice', options: ['Battery', 'Mains'] }]);
  await expectError(db, 'only an admin creates a category', 'SELECT catalog.create_category($1, $2, $3, NULL, 0, $4::jsonb)', [officerU, 'tools', 'Tools', '[]'], /only an admin manages categories/);
  const tools = (await q("SELECT catalog.create_category($1, 'tools', 'Tools', NULL, 10, '[]'::jsonb) AS id", [adminU]))[0].id;
  const drills = (await q('SELECT catalog.create_category($1, $2, $3, $4, 10, $5::jsonb) AS id', [adminU, 'drills', 'Drills', tools, attrs]))[0].id;
  await expectValue(db, 'an admin builds a category tree with required attributes (TC-PLT-16)', 'SELECT parent_id = $2 AND jsonb_array_length(required_attributes) = 2 AS ok FROM catalog.categories WHERE id = $1', [drills, tools], v => v.ok === true);
  for (const [name, bad] of [['an attribute needs a key in lower case', [{ key: 'Voltage', label: 'V', type: 'text' }]],
                             ['an attribute type is text, number or choice', [{ key: 'v', label: 'V', type: 'date' }]],
                             ['a choice lists its options', [{ key: 'v', label: 'V', type: 'choice' }]],
                             ['only a choice has options', [{ key: 'v', label: 'V', type: 'text', options: ['a'] }]],
                             ['attribute keys are unique in a category', [{ key: 'v', label: 'V', type: 'text' }, { key: 'v', label: 'W', type: 'number' }]],
                             ['an attribute has no unknown fields', [{ key: 'v', label: 'V', type: 'text', unit: 'kg' }]]]) {
    await expectError(db, name, 'SELECT catalog.update_category($1, $2, NULL, NULL, false, NULL, $3::jsonb, NULL)', [adminU, drills, JSON.stringify(bad)], /categories_required_attributes_shape/);
  }
  await expectError(db, 'a category cannot sit under its own subcategory', 'SELECT catalog.update_category($1, $2, NULL, $3, false, NULL, NULL, NULL)', [adminU, tools, drills], /cannot sit under itself/);
  await expectError(db, 'a category cannot be its own parent', 'SELECT catalog.update_category($1, $2, NULL, $2, false, NULL, NULL, NULL)', [adminU, tools], /cannot sit under itself/);
  await expectError(db, 'a slug is lower case words joined by hyphens', "SELECT catalog.create_category($1, 'Power Tools', 'Power tools', NULL, 0, '[]'::jsonb)", [adminU], /categories_slug_format/);
  await expectValue(db, 'an admin moves a category to the top level', 'SELECT catalog.update_category($1, $2, NULL, NULL, true, NULL, NULL, NULL) AS done', [adminU, drills], v => v.done === true);
  await q('SELECT catalog.update_category($1, $2, NULL, $3, false, NULL, NULL, NULL)', [adminU, drills, tools]);
  await expectError(db, 'a category is turned off, never deleted, while products use it', 'DELETE FROM catalog.categories WHERE id = $1', [cat], /foreign key/);

  const drill = (await q("INSERT INTO catalog.products (seller_org_id, category_id, title, channels, attributes) VALUES ($1,$2,'Cordless drill', ARRAY['b2c','b2b'], '{\"voltage\": \"18\"}') RETURNING id", [sellerO, drills]))[0].id;
  await expectError(db, 'a product missing a required attribute cannot be sent for review (TC-PLT-16)', "UPDATE catalog.products SET status = 'pending_review' WHERE id = $1", [drill], /missing required attributes: power_source/);
  await q(`UPDATE catalog.products SET attributes = attributes || '{"power_source": "Battery"}' WHERE id = $1`, [drill]);
  await expectError(db, 'a product needs a priced variant before review', "UPDATE catalog.products SET status = 'pending_review' WHERE id = $1", [drill], /no RWF price for channels: b2b, b2c/);
  const drillV = (await q("INSERT INTO catalog.variants (product_id, sku) VALUES ($1, 'DRILL-18') RETURNING id", [drill]))[0].id;
  await q("INSERT INTO catalog.price_rules (variant_id, channel, unit_price) VALUES ($1, 'b2c', 68000)", [drillV]);
  await expectError(db, 'every visible channel needs a price', "UPDATE catalog.products SET status = 'pending_review' WHERE id = $1", [drill], /no RWF price for channels: b2b$/);
  await q("INSERT INTO catalog.price_rules (variant_id, channel, unit_price) VALUES ($1, 'b2b', 64000)", [drillV]);
  await expectOk(db, 'a complete product is sent for review', "UPDATE catalog.products SET status = 'pending_review' WHERE id = $1", [drill]);
  await q('SELECT catalog.update_category($1, $2, NULL, NULL, false, NULL, NULL, false)', [adminU, drills]);
  await expectError(db, 'no new product goes into a category that is turned off', "INSERT INTO catalog.products (seller_org_id, category_id, title) VALUES ($1,$2,'Hammer drill')", [sellerO, drills], /turned off/);
  await expectOk(db, 'products already in a turned-off category keep it', "UPDATE catalog.products SET title = 'Cordless drill 18 V' WHERE id = $1", [drill]);
  await expectError(db, 'a unit cost is never negative', 'INSERT INTO catalog.variant_costs (variant_id, unit_cost) VALUES ($1, -1)', [drillV], /check/);
  await expectOk(db, 'a variant carries a unit cost in RWF (TC-SEL-02)', 'INSERT INTO catalog.variant_costs (variant_id, unit_cost) VALUES ($1, 52000)', [drillV]);
  await expectError(db, 'an image is JPEG, PNG or WebP', "INSERT INTO catalog.product_images (product_id, storage_key, sha256, content_type, size_bytes) VALUES ($1, 'images/x.gif', 'h', 'image/gif', 10)", [drill], /check/);
  await expectError(db, 'an image is at most 5 MB', "INSERT INTO catalog.product_images (product_id, storage_key, sha256, content_type, size_bytes) VALUES ($1, 'images/big', 'h', 'image/jpeg', 5242881)", [drill], /check/);
  for (let i = 0; i < 8; i += 1) await q("INSERT INTO catalog.product_images (product_id, storage_key, sha256, content_type, size_bytes, sort_order) VALUES ($1, 'images/' || $2, 'h', 'image/jpeg', 1000, $2::int)", [drill, String(i)]);
  await expectError(db, 'a product has at most 8 images (setting)', "INSERT INTO catalog.product_images (product_id, storage_key, sha256, content_type, size_bytes) VALUES ($1, 'images/9', 'h', 'image/jpeg', 1000)", [drill], /at most 8 images/);

  // ---- short references never collide (TC-DAT-04, FR-DAT-04): each reference column's own default, made
  // 100,000 times, gives 100,000 distinct values in its readable form.
  for (const [table, form] of [['orders.orders', /^ORD-\d{8}$/], ['rfq.rfqs', /^RFQ-\d{6}$/], ['rfq.purchase_orders', /^PO-\d+$/]]) {
    const def = (await q(`SELECT pg_get_expr(d.adbin, d.adrelid) AS expr FROM pg_attrdef d
                            JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
                           WHERE d.adrelid = $1::regclass AND a.attname = 'reference'`, [table]))[0];
    if (def === undefined) { bad(`${table} references never collide`, 'no default on reference'); continue; }
    const r = (await q(`SELECT count(*)::int AS n, count(DISTINCT v)::int AS d, bool_and(v ~ $1) AS shaped
                          FROM (SELECT ${def.expr} AS v FROM generate_series(1, 100000)) t`, [form.source]))[0];
    if (r.n === 100000 && r.d === 100000 && r.shaped) ok(`${table}: 100,000 references, all distinct and readable`);
    else bad(`${table} references never collide`, JSON.stringify(r));
  }

  // ---- a fixed search_path (19_search_path.sql; Sprint 5 task 9)
  const fns = await q(`SELECT n.nspname || '.' || p.proname AS name, p.prosecdef AS definer,
                              (SELECT c FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') AS sp
                         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname IN ('identity','catalog','orders','payments','rfq','platform','public')`);
  const HELPERS = ['platform.current_org_id', 'platform.current_user_id'];
  const unpinned = fns.filter((f) => f.sp === null && !HELPERS.includes(f.name)).map((f) => f.name);
  if (fns.length > 0 && unpinned.length === 0) ok(`every one of ${fns.length} functions but the two session helpers has a fixed search_path`);
  else bad('every function has a fixed search_path', unpinned.join(', ') || 'no functions found');
  const helpers = fns.filter((f) => HELPERS.includes(f.name));
  if (helpers.length === 2 && helpers.every((f) => f.sp === null && !f.definer)) ok('the session helpers stay inlinable for the policies (no settings, invoker rights)');
  else bad('the session helpers stay inlinable', JSON.stringify(helpers));
  const definers = fns.filter((f) => f.definer && f.sp !== 'search_path=pg_catalog, pg_temp').map((f) => f.name);
  if (definers.length === 0) ok('every SECURITY DEFINER function searches pg_catalog, pg_temp only');
  else bad('every SECURITY DEFINER function searches pg_catalog, pg_temp only', definers.join(', '));

  // ---- row-level security (07_rls.sql; the full policy set is checked in tests/test_rls.cjs)
  // Another seller's draft must stay invisible; active B2C listings are public by design (ADR 0003).
  await q("INSERT INTO catalog.products (seller_org_id, category_id, title) VALUES ($1,$2,'Other seller item')", [supplier2, cat]);
  const ownCount = (await q("SELECT count(*)::int AS n FROM catalog.products WHERE seller_org_id = $1", [sellerO]))[0].n;
  const publicCount = (await q("SELECT count(*)::int AS n FROM catalog.products WHERE seller_org_id <> $1 AND status = 'active' AND 'b2c' = ANY (channels)", [sellerO]))[0].n;
  await db.exec('SET ROLE app_user');
  await db.query("SELECT set_config('app.org_id', $1, false)", [sellerO]);
  await expectValue(db, "RLS: a seller sees its own products and no other seller's drafts", "SELECT count(*)::int AS n FROM catalog.products", [], v => v.n === ownCount + publicCount);
  await db.query("SELECT set_config('app.org_id', '', false)");
  await expectValue(db, 'RLS: no organisation set means no draft or private rows', "SELECT count(*)::int AS n FROM catalog.products WHERE status <> 'active'", [], v => v.n === 0);
  await db.exec('RESET ROLE');

  console.log('\n' + passed + ' checks passed, ' + failures.length + ' failed');
  if (failures.length) { console.log(failures.join('\n')); process.exit(1); }
})().catch(e => { console.error('crash', e); process.exit(2); });
