// Checks the row-level security policies in 07_rls.sql (ADR 0003, NFR-SEC-02) on PGlite.
// Usage: node tests/test_rls.cjs schema
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const dir = process.argv[2];
let passed = 0;
const failures = [];
const ok = (name) => { passed += 1; console.log('  ok  ' + name); };
const bad = (name, why) => { failures.push(name + ': ' + why); console.log('  FAIL ' + name + ' -> ' + why); };

(async () => {
  const db = new PGlite();
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  }
  const q = async (sql, p) => (await db.query(sql, p)).rows;
  const one = async (sql, p) => (await q(sql, p))[0];

  // Switch identity the way the API will: a role plus the two session settings.
  const as = async (role, org, user) => {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('app.org_id', $1, false), set_config('app.user_id', $2, false)", [org || '', user || '']);
    if (role) await db.exec(`SET ROLE ${role}`);
  };
  const count = async (sql, p) => (await one(`SELECT count(*)::int AS n FROM (${sql}) t`, p)).n;
  const expectCount = async (name, sql, p, n) => {
    try { const got = await count(sql, p); if (got === n) ok(name); else bad(name, `expected ${n}, got ${got}`); }
    catch (e) { bad(name, e.message); }
  };
  const expectRefused = async (name, sql, p) => {
    try {
      const r = await db.query(sql, p);
      if (r.affectedRows === 0) ok(name); else bad(name, `expected refusal, ${r.affectedRows} rows changed`);
    } catch (e) {
      if (/row-level security|permission denied/i.test(e.message)) ok(name); else bad(name, 'wrong error: ' + e.message);
    }
  };
  const expectWorks = async (name, sql, p) => {
    try { await db.query(sql, p); ok(name); } catch (e) { bad(name, e.message); }
  };

  // ---------------------------------------------------------------- world (as owner)
  await as(null);
  const user = async (phone, name) => (await one('INSERT INTO identity.users (phone_e164, full_name) VALUES ($1,$2) RETURNING id', [phone, name])).id;
  const org = async (kind, seller, name, status) => (await one(
    `INSERT INTO identity.organisations (kind, is_seller, seller_tier, legal_name, verification_status)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`, [kind, seller, seller ? 'starter' : null, name, status])).id;
  const member = (o, u, role) => q('INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ($1,$2,$3)', [o, u, role]);

  const uA = await user('+250788100001', 'Seller A owner');
  const uB = await user('+250788100002', 'Seller B owner');
  const uC = await user('+250788100003', 'Unverified seller owner');
  const uS = await user('+250788100004', 'Shopper');
  const uS2 = await user('+250788100005', 'Other shopper');
  const uBB = await user('+250788100006', 'Business buyer');
  const uBU = await user('+250788100007', 'Unverified business buyer');
  const uE = await user('+250788100008', 'Enterprise officer');
  const A = await org('business', true, 'Seller A', 'verified');
  const B = await org('business', true, 'Seller B', 'verified');
  const C = await org('business', true, 'Seller C', 'unverified');
  const BB = await org('business', false, 'Verified buyer', 'verified');
  const BU = await org('business', false, 'Unverified buyer', 'unverified');
  const E = await org('enterprise', false, 'Enterprise', 'verified');
  await member(A, uA, 'owner'); await member(B, uB, 'owner'); await member(C, uC, 'owner');
  await member(BB, uBB, 'owner'); await member(BU, uBU, 'owner'); await member(E, uE, 'procurement_officer');

  const cat = (await one("INSERT INTO catalog.categories (slug, name) VALUES ('staples','Staples') RETURNING id")).id;
  const product = async (seller, title, status, channels) => (await one(
    'INSERT INTO catalog.products (seller_org_id, category_id, title, status, channels) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [seller, cat, title, status, channels])).id;
  const pA = await product(A, 'A rice', 'active', ['b2c', 'b2b']);
  await product(A, 'A draft', 'draft', ['b2c']);
  const pBwholesale = await product(B, 'B wholesale only', 'active', ['b2b']);
  await product(B, 'B draft', 'draft', ['b2c']);
  const vA = (await one("INSERT INTO catalog.variants (product_id, sku) VALUES ($1,'A-RICE') RETURNING id", [pA])).id;
  const vB = (await one("INSERT INTO catalog.variants (product_id, sku) VALUES ($1,'B-WHOLE') RETURNING id", [pBwholesale])).id;
  await q('INSERT INTO catalog.stock_items (variant_id, on_hand) VALUES ($1, 10), ($2, 10)', [vA, vB]);
  await q(`INSERT INTO catalog.price_rules (variant_id, channel, buyer_org_id, min_qty, unit_price) VALUES
           ($1,'b2c',NULL,1,1000), ($1,'b2b',NULL,1,900), ($1,'b2b',$2,1,850), ($1,'b2b',$3,1,800)`, [vA, BB, BU]);

  const addr = (await one(`INSERT INTO orders.addresses (user_id, recipient_name, phone_e164, district, sector)
                           VALUES ($1,'Shopper','+250788100004','Gasabo','Remera') RETURNING id`, [uS])).id;
  const addr2 = (await one(`INSERT INTO orders.addresses (user_id, recipient_name, phone_e164, district, sector)
                            VALUES ($1,'Other','+250788100005','Kicukiro','Niboye') RETURNING id`, [uS2])).id;
  const co = (await one("INSERT INTO orders.checkouts (buyer_user_id, channel, total_amount, address_id) VALUES ($1,'b2c',5000,$2) RETURNING id", [uS, addr])).id;
  const ordA = (await one(`INSERT INTO orders.orders (checkout_id, channel, buyer_user_id, seller_org_id, subtotal, delivery_fee, total)
                           VALUES ($1,'b2c',$2,$3,4500,500,5000) RETURNING id`, [co, uS, A])).id;
  await q("INSERT INTO orders.order_lines (order_id, variant_id, title, sku, qty, unit_price, line_total) VALUES ($1,$2,'A rice','A-RICE',1,4500,4500)", [ordA, vA]);
  await q("INSERT INTO payments.payments (checkout_id, idempotency_key, payer_msisdn_enc, amount) VALUES ($1,'k-rls','\\x00',5000)", [co]);
  await q("INSERT INTO payments.invoices (number, order_id, seller_org_id, buyer_user_id, subtotal, tax_total, total) VALUES ('INV-900001',$1,$2,$3,4500,686,5000)", [ordA, A, uS]);
  const acctA = (await one("INSERT INTO payments.ledger_accounts (code, owner_type, owner_id, name) VALUES ('SELLER_PAYABLE:A','seller',$1,'A payable') RETURNING id", [A])).id;
  const acctB = (await one("INSERT INTO payments.ledger_accounts (code, owner_type, owner_id, name) VALUES ('SELLER_PAYABLE:B','seller',$1,'B payable') RETURNING id", [B])).id;
  await q('SELECT payments.post_sale($1,$2,10000,800)', [ordA, acctA]);
  await q("INSERT INTO platform.notifications (user_id, kind, channel, template) VALUES ($1,'order','in_app','t'), ($2,'order','in_app','t')", [uS, uS2]);

  const rfq = async (status, title) => (await one(
    `INSERT INTO rfq.rfqs (enterprise_org_id, created_by, title, status, opens_at, scheduled_closes_at, closes_at)
     VALUES ($1,$2,$3,$4, now() - interval '1 hour', now() + interval '1 hour', now() + interval '1 hour') RETURNING id`,
    [E, uE, title, status])).id;
  const rOpen = await rfq('open', 'Open RFQ');
  const rDraft = (await one("INSERT INTO rfq.rfqs (enterprise_org_id, created_by, title) VALUES ($1,$2,'Draft RFQ') RETURNING id", [E, uE])).id;
  const rSoon = (await one(
    `INSERT INTO rfq.rfqs (enterprise_org_id, created_by, title, status, opens_at, scheduled_closes_at, closes_at)
     VALUES ($1,$2,'Closing soon','open', now() - interval '1 hour', now() + interval '60 seconds', now() + interval '60 seconds') RETURNING id`,
    [E, uE])).id;
  const bid = (r, s, u, price, key) => q(
    `INSERT INTO rfq.bids (rfq_id, supplier_org_id, submitted_by, total_price, lead_time_days, valid_until, idempotency_key)
     VALUES ($1,$2,$3,$4,7,current_date + 30,$5)`, [r, s, u, price, key]);
  await bid(rOpen, A, uA, 100000, 'a-1');
  await bid(rOpen, B, uB, 95000, 'b-1');

  // ---------------------------------------------------------------- coverage
  await expectCount('every table in the six schemas has RLS enabled',
    `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND n.nspname IN ('identity','catalog','orders','payments','rfq','platform')
        AND NOT c.relrowsecurity`, [], 0);
  await expectCount('every table has a service policy',
    `SELECT 1 FROM pg_tables t WHERE t.schemaname IN ('identity','catalog','orders','payments','rfq','platform')
        AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = t.schemaname AND p.tablename = t.tablename
                          AND p.policyname = 'service_all')`, [], 0);

  // ---------------------------------------------------------------- catalog
  await as('app_user', A, uA);
  await expectCount("seller sees its own draft and no other seller's draft",
    "SELECT 1 FROM catalog.products WHERE status = 'draft'", [], 1);
  await as('app_user', null, uS);
  await expectCount('shopper sees only active B2C products', 'SELECT 1 FROM catalog.products', [], 1);
  await expectCount('shopper sees only the B2C list price', 'SELECT 1 FROM catalog.price_rules', [], 1);
  await as('app_user', BU, uBU);
  await expectCount('unverified business buyer sees no wholesale prices',
    "SELECT 1 FROM catalog.price_rules WHERE channel = 'b2b'", [], 0);
  await as('app_user', BB, uBB);
  await expectCount("verified business buyer sees B2B list and its own price, not another buyer's",
    "SELECT 1 FROM catalog.price_rules WHERE channel = 'b2b'", [], 2);
  await expectCount('verified business buyer sees B2B-only listings', 'SELECT 1 FROM catalog.products WHERE id = $1', [pBwholesale], 1);
  await as('app_public');
  await expectCount('public role sees active B2C products only', 'SELECT 1 FROM catalog.products', [], 1);
  await expectCount('public role sees B2C list prices only', 'SELECT 1 FROM catalog.price_rules', [], 1);
  await expectRefused('public role cannot read orders', 'SELECT 1 FROM orders.orders');

  await as('app_user', C, uC);
  await expectRefused('unverified seller cannot publish (verification lock)',
    "INSERT INTO catalog.products (seller_org_id, category_id, title, status) VALUES ($1,$2,'C item','active')", [C, cat]);
  await expectWorks('unverified seller can save a draft',
    "INSERT INTO catalog.products (seller_org_id, category_id, title) VALUES ($1,$2,'C draft')", [C, cat]);
  // The lock holds in every status but verified, and for staff (app_service) too (migration 14).
  for (const status of ['pending', 'rejected', 'suspended']) {
    await as(null);
    await q(`UPDATE identity.organisations SET verification_status = $2, suspended_at = CASE WHEN $2 = 'suspended' THEN now() END,
                    suspended_by = CASE WHEN $2 = 'suspended' THEN $3::uuid END, suspension_reason = CASE WHEN $2 = 'suspended' THEN 'check' END,
                    status_before_suspension = CASE WHEN $2 = 'suspended' THEN 'verified' END
              WHERE id = $1`, [C, status, uC]);
    await as('app_user', C, uC);
    await expectRefused(`${status} seller cannot publish (verification lock)`,
      "INSERT INTO catalog.products (seller_org_id, category_id, title, status) VALUES ($1,$2,'C item','active')", [C, cat]);
  }
  await as('app_service');
  await expectRefused("staff cannot make an unverified seller's draft active (verification lock)",
    "UPDATE catalog.products SET status = 'active' WHERE seller_org_id = $1 AND title = 'C draft'", [C]);
  await expectRefused("staff cannot insert an active product for an unverified seller (verification lock)",
    "INSERT INTO catalog.products (seller_org_id, category_id, title, status) VALUES ($1,$2,'C staff item','active')", [C, cat]);
  await expectWorks("staff can still edit a verified seller's live product",
    "UPDATE catalog.products SET title = title WHERE id = $1", [pA]);
  await as(null);
  await q(`UPDATE identity.organisations SET verification_status = 'unverified', suspended_at = NULL, suspended_by = NULL,
                  suspension_reason = NULL, status_before_suspension = NULL WHERE id = $1`, [C]);
  await as('app_user', C, uC);
  await expectRefused("unverified seller cannot mark its own organisation verified",
    "UPDATE identity.organisations SET verification_status = 'verified' WHERE id = $1", [C]);
  await as('app_user', B, uB);
  await expectRefused("seller cannot edit another seller's product", "UPDATE catalog.products SET title = 'x' WHERE id = $1", [pA]);
  await expectRefused("seller cannot add a price to another seller's variant",
    "INSERT INTO catalog.price_rules (variant_id, channel, min_qty, unit_price) VALUES ($1,'b2c',1,1)", [vA]);

  // ---------------------------------------------------------------- orders and money
  await as('app_user', null, uS);
  await expectCount('shopper sees its order', 'SELECT 1 FROM orders.orders', [], 1);
  await expectCount('shopper sees its order lines and invoice',
    'SELECT 1 FROM orders.order_lines UNION ALL SELECT 1 FROM payments.invoices', [], 2);
  await expectWorks('shopper checkout can reserve the seller\'s stock (definer function)',
    'SELECT catalog.reserve_stock($1, $2, 2)', [vA, ordA]);
  await as('app_user', null, uS2);
  await expectCount("another shopper sees none of it",
    'SELECT 1 FROM orders.orders UNION ALL SELECT 1 FROM payments.invoices UNION ALL SELECT 1 FROM payments.payments', [], 0);
  await expectCount('another shopper sees only its own address', 'SELECT 1 FROM orders.addresses', [], 1);
  await expectCount('another shopper sees only its own notification', 'SELECT 1 FROM platform.notifications', [], 1);
  await as('app_user', A, uA);
  await expectCount('seller sees its order, the payment and the delivery address',
    'SELECT 1 FROM orders.orders UNION ALL SELECT 1 FROM payments.payments UNION ALL SELECT 1 FROM orders.addresses', [], 3);
  await expectCount('seller sees its own ledger entries only', 'SELECT 1 FROM payments.ledger_entries', [], 1);
  await expectRefused('seller cannot write to the ledger',
    "INSERT INTO payments.ledger_entries (txn_id, account_id, direction, amount) VALUES (gen_random_uuid(), $1, 'credit', 1)", [acctA]);
  await expectRefused('seller cannot read the balances view', 'SELECT 1 FROM payments.account_balances');
  await as('app_user', B, uB);
  await expectCount("another seller sees none of seller A's order, money or address",
    `SELECT 1 FROM orders.orders UNION ALL SELECT 1 FROM payments.payments UNION ALL SELECT 1 FROM orders.addresses
     UNION ALL SELECT 1 FROM payments.ledger_entries`, [], 0);
  await expectCount("another seller sees seller A's stock reservation not at all", 'SELECT 1 FROM catalog.stock_reservations', [], 0);
  void acctB; void addr2;

  // ---------------------------------------------------------------- rfq and bids
  await as('app_user', A, uA);
  await expectCount('supplier sees the open RFQ but not the draft', 'SELECT 1 FROM rfq.rfqs WHERE id IN ($1,$2)', [rOpen, rDraft], 1);
  await expectCount('supplier sees only its own bid', 'SELECT 1 FROM rfq.bids', [], 1);
  await expectRefused('supplier cannot read the ranking view', 'SELECT 1 FROM rfq.bid_ranking');
  await expectRefused('supplier cannot bid as another supplier',
    `INSERT INTO rfq.bids (rfq_id, supplier_org_id, submitted_by, total_price, lead_time_days, valid_until, idempotency_key)
     VALUES ($1,$2,$3,90000,7,current_date + 30,'forged')`, [rOpen, B, uA]);
  await expectWorks('supplier bids inside the final window',
    `INSERT INTO rfq.bids (rfq_id, supplier_org_id, submitted_by, total_price, lead_time_days, valid_until, idempotency_key)
     VALUES ($1,$2,$3,90000,7,current_date + 30,'snipe')`, [rSoon, A, uA]);
  await as(null);
  const ext = await one('SELECT extract(epoch FROM closes_at - scheduled_closes_at)::int AS s FROM rfq.rfqs WHERE id = $1', [rSoon]);
  if (ext.s >= 115 && ext.s <= 125) ok('anti-sniping still extends the end time under RLS (definer trigger)');
  else bad('anti-sniping still extends the end time under RLS (definer trigger)', `extended by ${ext.s} s`);
  await as('app_user', BB, uBB);
  await expectCount('a non-seller organisation sees no RFQs', 'SELECT 1 FROM rfq.rfqs', [], 0);
  await as('app_user', E, uE);
  await expectCount('the enterprise sees all its RFQs and every bid',
    'SELECT 1 FROM rfq.rfqs UNION ALL SELECT 1 FROM rfq.bids', [], 3 + 3);
  await as('app_user', null, null);
  await expectCount('no organisation or user set sees no RFQs, bids or orders',
    'SELECT 1 FROM rfq.rfqs UNION ALL SELECT 1 FROM rfq.bids UNION ALL SELECT 1 FROM orders.orders', [], 0);

  // ---------------------------------------------------------------- audit and service
  await as('app_user', A, uA);
  await expectWorks('a member writes an audit row for its own action',
    "INSERT INTO platform.audit_log (actor_user_id, action, subject_type, details) VALUES ($1,'product.updated','product','{}')", [uA]);
  await expectRefused('a member cannot write an audit row as someone else',
    "INSERT INTO platform.audit_log (actor_user_id, action, subject_type, details) VALUES ($1,'x','product','{}')", [uB]);
  await expectRefused('a member cannot read the audit log', 'SELECT 1 FROM platform.audit_log');
  await as(null);
  await as('app_user', B, uB);
  await expectWorks('second member writes an audit row',
    "INSERT INTO platform.audit_log (actor_user_id, action, subject_type, details) VALUES ($1,'product.updated','product','{}')", [uB]);
  await as(null);
  const brk = await one('SELECT platform.audit_first_break() AS id');
  if (brk.id === null) ok('the audit hash chain is intact after app_user inserts'); else bad('the audit hash chain is intact after app_user inserts', 'break at ' + brk.id);
  await as('app_service');
  await expectCount('the service role sees every order and bid',
    'SELECT 1 FROM orders.orders UNION ALL SELECT 1 FROM rfq.bids', [], 1 + 3);

  // ---------------------------------------------------------------- accounts (10_accounts.sql, ADR 0007)
  await as('app_user', null, uS);
  await expectWorks('a user records the 18+ declaration for themself',
    "INSERT INTO identity.consents (user_id, purpose, policy_version, granted) VALUES ($1,'age_18','2026-12',true)", [uS]);
  await expectWorks('a user adds their own authenticator factor',
    "INSERT INTO identity.mfa_factors (user_id, secret_cipher) VALUES ($1, '\\x01')", [uS]);
  await expectWorks('a user adds their own recovery code',
    "INSERT INTO identity.mfa_recovery_codes (user_id, code_hash) VALUES ($1, 'h1')", [uS]);
  await expectRefused('a user cannot add a factor for someone else',
    "INSERT INTO identity.mfa_factors (user_id, secret_cipher) VALUES ($1, '\\x01')", [uS2]);
  await expectRefused('a user cannot add a recovery code for someone else',
    "INSERT INTO identity.mfa_recovery_codes (user_id, code_hash) VALUES ($1, 'h2')", [uS2]);
  await as('app_user', null, uS2);
  await expectCount("a user sees no one else's factor or recovery codes",
    'SELECT 1 FROM identity.mfa_factors UNION ALL SELECT 1 FROM identity.mfa_recovery_codes', [], 0);
  await expectRefused("a user cannot remove someone else's factor", 'DELETE FROM identity.mfa_factors WHERE user_id = $1', [uS]);
  await as('app_public');
  await expectRefused('the public role cannot read factors', 'SELECT 1 FROM identity.mfa_factors');
  await as('app_service');
  await expectCount('sign-in (service role) sees the factor and codes',
    'SELECT 1 FROM identity.mfa_factors UNION ALL SELECT 1 FROM identity.mfa_recovery_codes', [], 2);

  // ---------------------------------------------------------------- contact change (11_contact_change.sql)
  await as(null);
  await q("UPDATE identity.users SET phone_verified_at = now() WHERE id = $1", [uS]);
  await as('app_user', null, uS);
  await expectRefused('a user cannot set their own phone as verified',
    'UPDATE identity.users SET phone_verified_at = now() WHERE id = $1', [uS]);
  await expectWorks('a user changes their own phone number',
    "UPDATE identity.users SET phone_e164 = '+250788100999', updated_at = now() WHERE id = $1", [uS]);
  await as(null);
  await expectCount('the changed number is no longer verified',
    'SELECT 1 FROM identity.users WHERE id = $1 AND phone_verified_at IS NULL', [uS], 1);

  // ---------------------------------------------------------------- organisations and members (12_organisations.sql)
  await as(null);
  const uM = await user('+250788100011', 'Seller A manager');
  const uK = await user('+250788100012', 'Seller A clerk');
  const uN = await user('+250788100013', 'Newcomer');
  await q("UPDATE identity.users SET email = 'newcomer@example.test' WHERE id = $1", [uN]);
  await member(A, uM, 'manager'); await member(A, uK, 'stock_clerk');

  await as('app_user', null, uN);
  const made = await one("SELECT identity.create_organisation('business', 'Newcomer Ltd', NULL, 'Gasabo', NULL, NULL) AS id");
  await as(null);
  await expectCount('creating an organisation makes the caller its only, active owner',
    "SELECT 1 FROM identity.memberships WHERE organisation_id = $1 AND user_id = $2 AND role = 'owner' AND status = 'active'", [made.id, uN], 1);
  await expectCount('a created organisation is unverified and not a seller',
    "SELECT 1 FROM identity.organisations WHERE id = $1 AND verification_status = 'unverified' AND NOT is_seller", [made.id], 1);
  await as('app_user', null, null);
  await expectRefused('creating an organisation needs a signed-in user',
    "SELECT identity.create_organisation('business', 'Nobody Ltd', NULL, NULL, NULL, NULL)");
  await as('app_user', null, uN);
  await expectRefused('a user cannot insert an organisation directly',
    "INSERT INTO identity.organisations (kind, legal_name) VALUES ('business', 'Direct Ltd')");

  await as('app_user', A, uK);
  await expectRefused('a stock clerk cannot invite', "SELECT * FROM identity.invite_member($1, NULL, 'buyer', NULL)", ['+250788100013']);
  await expectRefused('a stock clerk cannot add a membership directly',
    "INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ($1,$2,'owner')", [A, uK]);
  await expectRefused('a stock clerk cannot make itself owner',
    "UPDATE identity.memberships SET role = 'owner' WHERE user_id = $1", [uK]);
  await expectRefused("a stock clerk cannot edit the organisation's profile",
    "UPDATE identity.organisations SET trade_name = 'X' WHERE id = $1", [A]);
  await as('app_user', A, uM);
  await expectWorks("a manager edits the organisation's profile", "UPDATE identity.organisations SET trade_name = 'A shop' WHERE id = $1", [A]);
  await expectRefused('a manager cannot change a membership', "UPDATE identity.memberships SET spend_limit = 5 WHERE user_id = $1", [uK]);

  await as('app_user', A, uA);
  const inv = await one("SELECT * FROM identity.invite_member(NULL, $1, 'buyer', 50000)", ['NEWCOMER@example.test']);
  if (inv.membership_id && inv.problem === null) ok('an owner invites an account by email, any case'); else bad('an owner invites an account by email, any case', JSON.stringify(inv));
  const again = await one("SELECT * FROM identity.invite_member($1, NULL, 'buyer', NULL)", ['+250788100013']);
  if (again.problem === 'already_member') ok('inviting again for the same role is refused'); else bad('inviting again for the same role is refused', JSON.stringify(again));
  const none = await one("SELECT * FROM identity.invite_member($1, NULL, 'buyer', NULL)", ['+250788999999']);
  if (none.problem === 'no_account' && none.membership_id === null) ok('an unknown contact has no account'); else bad('an unknown contact has no account', JSON.stringify(none));
  await expectCount('the owner sees the invited person by name', 'SELECT 1 FROM identity.users WHERE id = $1', [uN], 1);
  await expectCount('an invitation is not a membership in use',
    "SELECT 1 FROM identity.memberships WHERE id = $1 AND status = 'invited'", [inv.membership_id], 1);

  await as('app_user', null, uS);
  await expectCount("a user sees no one else's invitations", 'SELECT * FROM identity.my_invitations(NULL, NULL, 10)', [], 0);
  const stolen = await one('SELECT identity.answer_invitation($1, true) AS org', [inv.membership_id]);
  if (stolen.org === null) ok("a user cannot accept someone else's invitation"); else bad("a user cannot accept someone else's invitation", 'accepted');
  await as('app_user', null, uN);
  await expectCount('the invitee sees their invitation', 'SELECT * FROM identity.my_invitations(NULL, NULL, 10)', [], 1);
  await expectCount('before accepting, the invitee sees only their own membership row', 'SELECT 1 FROM identity.memberships WHERE organisation_id = $1', [A], 1);
  const accepted = await one('SELECT identity.answer_invitation($1, true) AS org', [inv.membership_id]);
  if (accepted.org === A) ok('the invitee accepts their invitation'); else bad('the invitee accepts their invitation', JSON.stringify(accepted));
  const twice = await one('SELECT identity.answer_invitation($1, false) AS org', [inv.membership_id]);
  if (twice.org === null) ok('an answered invitation cannot be answered again'); else bad('an answered invitation cannot be answered again', 'answered');
  await expectCount('after accepting, the membership is active',
    "SELECT 1 FROM identity.memberships WHERE id = $1 AND status = 'active'", [inv.membership_id], 1);


  // ---------------------------------------------------------------- verification (13_verification.sql, ADR 0008)
  // Cases and documents belong to the owner (DB spec 11.1 Caller "Owner"); officers work as app_service.
  await as(null);
  const uCM = await user('+250788100021', 'Unverified seller manager');
  const uO = await user('+250788100022', 'Officer');
  await q("INSERT INTO identity.staff_roles (user_id, role) VALUES ($1, 'verification_officer')", [uO]);
  await member(C, uCM, 'manager');
  await as('app_user', C, uCM);
  await expectRefused('a manager cannot submit a verification case', "INSERT INTO identity.verification_cases (organisation_id, level) VALUES ($1, 'full')", [C]);
  await as('app_user', C, uC);
  await expectRefused('an owner cannot submit a case already decided', "INSERT INTO identity.verification_cases (organisation_id, level, status, decided_by, decided_at) VALUES ($1, 'full', 'approved', $2, now())", [C, uO]);
  await expectRefused('an owner cannot submit a case for another organisation', "INSERT INTO identity.verification_cases (organisation_id, level) VALUES ($1, 'basic')", [BU]);
  const cCase = await one("INSERT INTO identity.verification_cases (organisation_id, level) VALUES ($1, 'full') RETURNING id", [C]);
  await expectWorks('the owner uploads a document to their case', "INSERT INTO identity.documents (case_id, doc_type, storage_key, sha256) VALUES ($1, 'tin', 'quarantine/x', 'h')", [cCase.id]);
  await expectCount('the owner sees their case', 'SELECT 1 FROM identity.verification_cases WHERE id = $1', [cCase.id], 1);
  await expectCount('the owner sees their documents', 'SELECT 1 FROM identity.documents WHERE case_id = $1', [cCase.id], 1);
  await expectCount('the owner sees the case history', 'SELECT 1 FROM identity.verification_case_events WHERE case_id = $1', [cCase.id], 1);
  const miss = await one('SELECT identity.missing_documents($1) AS m', [cCase.id]);
  if (Array.isArray(miss.m) && miss.m.includes('tin')) ok('the owner sees what is missing (a quarantined upload does not count)'); else bad('the owner sees what is missing', JSON.stringify(miss));
  await expectRefused('the owner cannot decide their own case', "UPDATE identity.verification_cases SET status = 'approved', decided_by = $2 WHERE id = $1", [cCase.id, uO]);
  await expectRefused('the owner cannot mark an upload clean', "UPDATE identity.documents SET scan_status = 'clean' WHERE case_id = $1", [cCase.id]);
  await expectRefused('the owner cannot set the organisation verified', "UPDATE identity.organisations SET verification_status = 'verified' WHERE id = $1", [C]);
  await expectRefused('the owner cannot suspend or restore', 'SELECT identity.restore_organisation($1, $2, $3)', [C, 'x', uC]);
  await expectRefused('the owner cannot read the suspension history', 'SELECT * FROM identity.suspensions');
  const early = await one('SELECT identity.resubmit_case($1) AS done', [cCase.id]);
  if (early.done === false) ok('a pending case cannot be resubmitted'); else bad('a pending case cannot be resubmitted', 'resubmitted');
  await as('app_user', C, uCM);
  await expectCount('a manager does not see the case', 'SELECT 1 FROM identity.verification_cases WHERE id = $1', [cCase.id], 0);
  await expectCount('a manager does not see the documents', 'SELECT 1 FROM identity.documents WHERE case_id = $1', [cCase.id], 0);
  await expectCount('a manager sees the organisation status', "SELECT 1 FROM identity.organisations WHERE id = $1 AND verification_status = 'pending'", [C], 1);
  await expectRefused('a manager cannot upload a document', "INSERT INTO identity.documents (case_id, doc_type, storage_key, sha256) VALUES ($1, 'tin', 'quarantine/y', 'h')", [cCase.id]);
  await as('app_user', B, uB);
  await expectCount("another seller's owner sees none of it", 'SELECT 1 FROM identity.verification_cases WHERE id = $1', [cCase.id], 0);
  await expectCount("another seller's owner sees no documents", 'SELECT 1 FROM identity.documents WHERE case_id = $1', [cCase.id], 0);
  await expectCount("another seller's owner sees no history", 'SELECT 1 FROM identity.verification_case_events WHERE case_id = $1', [cCase.id], 0);
  await expectCount('another owner learns nothing from the missing list', 'SELECT 1 FROM (SELECT identity.missing_documents($1) AS m) t WHERE cardinality(m) > 0', [cCase.id], 0);
  await as('app_service');
  await expectWorks('an officer (as app_service) asks for more information',
    "UPDATE identity.verification_cases SET status = 'needs_info', decided_by = $2, decision_reason = 'The TIN is not readable.' WHERE id = $1", [cCase.id, uO]);
  await as('app_user', C, uCM);
  const notOwner = await one('SELECT identity.resubmit_case($1) AS done', [cCase.id]);
  if (notOwner.done === false) ok('a manager cannot resubmit'); else bad('a manager cannot resubmit', 'resubmitted');
  await as('app_user', C, uC);
  const resub = await one('SELECT identity.resubmit_case($1) AS done', [cCase.id]);
  if (resub.done === true) ok('the owner resubmits after a request for information'); else bad('the owner resubmits', 'refused');

  // ---------------------------------------------------------------- owner's decisions (migration 15)
  // An officer who belongs to the organisation cannot decide its case, whatever the role.
  await as(null);
  await member(C, uO, 'stock_clerk');
  await as('app_service');
  await expectRefused('an officer cannot decide a case for an organisation they belong to',
    "UPDATE identity.verification_cases SET status = 'rejected', decided_by = $2, decision_reason = 'x' WHERE id = $1", [cCase.id, uO]);
  await as(null);
  await q("UPDATE identity.memberships SET status = 'removed' WHERE organisation_id = $1 AND user_id = $2", [C, uO]);
  // A suspended seller's live listings are hidden from buyers, not changed, and shown again on restore.
  await q(`UPDATE identity.organisations SET verification_status = 'suspended', suspended_at = now(), suspended_by = $2,
                  suspension_reason = 'check', status_before_suspension = 'verified' WHERE id = $1`, [A, uO]);
  await as('app_user', null, uS);
  await expectCount("a shopper does not see a suspended seller's listing", 'SELECT 1 FROM catalog.products WHERE id = $1', [pA], 0);
  await expectCount("a shopper does not see its variants or prices",
    'SELECT 1 FROM catalog.variants WHERE id = $1 UNION ALL SELECT 1 FROM catalog.price_rules WHERE variant_id = $1', [vA], 0);
  await as('app_user', BB, uBB);
  await expectCount("a verified buyer does not see a suspended seller's listing", 'SELECT 1 FROM catalog.products WHERE id = $1', [pA], 0);
  await as('app_public');
  await expectCount("the public does not see a suspended seller's listing", 'SELECT 1 FROM catalog.products WHERE id = $1', [pA], 0);
  await as('app_user', A, uA);
  await expectCount('the suspended seller still sees its own listing', "SELECT 1 FROM catalog.products WHERE id = $1 AND status = 'active'", [pA], 1);
  await as(null);
  await q(`UPDATE identity.organisations SET verification_status = 'verified', suspended_at = NULL, suspended_by = NULL,
                  suspension_reason = NULL, status_before_suspension = NULL WHERE id = $1`, [A]);
  await as('app_user', null, uS);
  await expectCount('restored, the listing is shown again', 'SELECT 1 FROM catalog.products WHERE id = $1', [pA], 1);
  // Bids come from verified sellers only (FR-PLT-09).
  await as('app_user', C, uC);
  await expectRefused('an unverified seller cannot bid',
    `INSERT INTO rfq.bids (rfq_id, supplier_org_id, submitted_by, total_price, lead_time_days, valid_until, idempotency_key)
     VALUES ($1,$2,$3,90000,7,current_date + 30,'c-1')`, [rOpen, C, uC]);

  // ---------------------------------------------------------------- catalogue (17_catalogue.sql, ADR 0009; NFR-SEC-02)
  // A unit cost is the seller's own business; photos follow their product; only admins change categories.
  await as('app_user', A, uA);
  await expectWorks('a seller records the unit cost of its variant', 'INSERT INTO catalog.variant_costs (variant_id, unit_cost) VALUES ($1, 700)', [vA]);
  await expectWorks('a seller attaches a photo to its product',
    "INSERT INTO catalog.product_images (product_id, storage_key, sha256, content_type, size_bytes) VALUES ($1, 'images/a-rice', 'h', 'image/jpeg', 1000)", [pA]);
  const pAdraft = (await one("SELECT id FROM catalog.products WHERE title = 'A draft'")).id;
  await expectWorks('a seller attaches a photo to its draft',
    "INSERT INTO catalog.product_images (product_id, storage_key, sha256, content_type, size_bytes) VALUES ($1, 'images/a-draft', 'h', 'image/jpeg', 1000)", [pAdraft]);
  await expectCount('the seller sees its unit cost', 'SELECT 1 FROM catalog.variant_costs WHERE variant_id = $1', [vA], 1);
  await expectRefused('a seller cannot add a category', "INSERT INTO catalog.categories (slug, name) VALUES ('mine', 'Mine')");
  await expectRefused('a seller cannot rename a category', "UPDATE catalog.categories SET name = 'x' WHERE id = $1", [cat]);
  await expectRefused('a seller cannot call the admin category functions', "SELECT catalog.create_category($1, 'mine', 'Mine', NULL, 0, '[]'::jsonb)", [uA]);
  await as('app_user', B, uB);
  await expectCount('another seller does not see the unit cost', 'SELECT 1 FROM catalog.variant_costs WHERE variant_id = $1', [vA], 0);
  await expectRefused('another seller cannot set the unit cost', 'INSERT INTO catalog.variant_costs (variant_id, unit_cost) VALUES ($1, 1)', [vA]);
  await expectRefused('another seller cannot change the unit cost', 'UPDATE catalog.variant_costs SET unit_cost = 1 WHERE variant_id = $1', [vA]);
  await expectRefused('another seller cannot attach a photo to the product',
    "INSERT INTO catalog.product_images (product_id, storage_key, sha256, content_type, size_bytes) VALUES ($1, 'images/b-on-a', 'h', 'image/jpeg', 1000)", [pA]);
  await expectRefused("another seller cannot remove the product's photo", 'DELETE FROM catalog.product_images WHERE product_id = $1', [pA]);
  await expectCount("another seller sees the live listing's photo", 'SELECT 1 FROM catalog.product_images WHERE product_id = $1', [pA], 1);
  await expectCount("another seller does not see the draft's photo", 'SELECT 1 FROM catalog.product_images WHERE product_id = $1', [pAdraft], 0);
  await as('app_user', BB, uBB);
  await expectCount('a buyer does not see the unit cost', 'SELECT 1 FROM catalog.variant_costs', [], 0);
  await as('app_user', null, uS);
  await expectCount('a shopper does not see the unit cost', 'SELECT 1 FROM catalog.variant_costs', [], 0);
  await expectCount("a shopper sees the live listing's photo", 'SELECT 1 FROM catalog.product_images WHERE product_id = $1', [pA], 1);
  await as('app_public');
  await expectRefused('the public cannot read unit costs at all', 'SELECT * FROM catalog.variant_costs');
  await expectCount("the public sees the live listing's photo", 'SELECT 1 FROM catalog.product_images WHERE product_id = $1', [pA], 1);
  await expectCount("the public does not see the draft's photo", 'SELECT 1 FROM catalog.product_images WHERE product_id = $1', [pAdraft], 0);
  await as('app_user', A, uA);
  await expectWorks('the seller removes its own photo', "DELETE FROM catalog.product_images WHERE storage_key = 'images/a-draft'");

  // ---------------------------------------------------------------- tenant isolation between sellers (NFR-SEC-02, TC-NFR-SEC-02)
  // The second line under the API suite (apps/api/src/tenant-isolation.test.ts): seller B, acting as itself,
  // reaches nothing of seller A's draft, and changes none of A's variants, prices, stock or photos.
  await as(null);
  const vAdraft = (await one("INSERT INTO catalog.variants (product_id, sku) VALUES ($1, 'A-DRAFT-1') RETURNING id", [pAdraft])).id;
  await q('INSERT INTO catalog.stock_items (variant_id, on_hand) VALUES ($1, 5)', [vAdraft]);
  await q("INSERT INTO catalog.price_rules (variant_id, channel, min_qty, unit_price) VALUES ($1, 'b2c', 1, 2000)", [vAdraft]);
  await q("INSERT INTO catalog.stock_movements (variant_id, delta, reason) VALUES ($1, 5, 'receive')", [vAdraft]);
  await q("INSERT INTO catalog.product_images (product_id, storage_key, sha256, content_type, size_bytes) VALUES ($1, 'images/a-draft-2', 'h', 'image/jpeg', 1000)", [pAdraft]);
  await as('app_user', B, uB);
  await expectCount("another seller sees none of seller A's draft: product, variant, price, stock or stock record",
    `SELECT 1 FROM catalog.products WHERE id = $1 UNION ALL SELECT 1 FROM catalog.variants WHERE id = $2
     UNION ALL SELECT 1 FROM catalog.price_rules WHERE variant_id = $2 UNION ALL SELECT 1 FROM catalog.stock_items WHERE variant_id = $2
     UNION ALL SELECT 1 FROM catalog.stock_movements WHERE variant_id = $2`, [pAdraft, vAdraft], 0);
  await expectCount("another seller sees no stock records of seller A's live listing", 'SELECT 1 FROM catalog.stock_movements WHERE variant_id = $1', [vA], 0);
  await expectRefused("another seller cannot add a variant to seller A's product", "INSERT INTO catalog.variants (product_id, sku) VALUES ($1, 'B-ON-A')", [pA]);
  await expectRefused("another seller cannot change seller A's variant", "UPDATE catalog.variants SET sku = 'x' WHERE id = $1", [vA]);
  await expectRefused("another seller cannot change seller A's price", "UPDATE catalog.price_rules SET unit_price = 1 WHERE variant_id = $1", [vA]);
  await expectRefused("another seller cannot change seller A's stock", 'UPDATE catalog.stock_items SET on_hand = 0 WHERE variant_id = $1', [vA]);
  await expectRefused("another seller cannot record stock against seller A's variant", "INSERT INTO catalog.stock_movements (variant_id, delta, reason) VALUES ($1, -5, 'adjust')", [vA]);
  await expectRefused("another seller cannot change the description of seller A's photo", "UPDATE catalog.product_images SET alt_text = 'x' WHERE product_id = $1", [pA]);
  await expectRefused("another seller cannot move seller A's draft into its own organisation", 'UPDATE catalog.products SET seller_org_id = $2 WHERE id = $1', [pAdraft, B]);
  await expectCount("another seller sees none of seller A's order lines", 'SELECT 1 FROM orders.order_lines', [], 0);
  await as(null);
  const unchanged = await one(
    `SELECT (SELECT on_hand FROM catalog.stock_items WHERE variant_id = $1) AS on_hand, (SELECT sku FROM catalog.variants WHERE id = $1) AS sku,
            (SELECT count(*)::int FROM catalog.stock_movements WHERE variant_id = $1) AS moves, (SELECT seller_org_id FROM catalog.products WHERE id = $2) AS owner`, [vA, pAdraft]);
  if (unchanged.sku === 'A-RICE' && unchanged.owner === A) ok("seller A's rows are as they were"); else bad("seller A's rows are as they were", JSON.stringify(unchanged));

  // ---------------------------------------------------------------- staff review of a product (migration 18)
  await as(null);
  const uAdm = await user('+250788100031', 'Admin');
  const uAdmA = await user('+250788100032', 'Admin who works for seller A');
  await q("INSERT INTO identity.staff_roles (user_id, role) VALUES ($1, 'admin'), ($2, 'admin')", [uAdm, uAdmA]);
  await member(A, uAdmA, 'manager');
  await as('app_user', A, uA);
  await expectRefused('a verified seller cannot create a product already listed (review)',
    "INSERT INTO catalog.products (seller_org_id, category_id, title, status) VALUES ($1,$2,'A shortcut','active')", [A, cat]);
  await expectRefused('a verified seller cannot list its own draft (review)', "UPDATE catalog.products SET status = 'active' WHERE id = $1", [pAdraft]);
  await expectRefused('a seller cannot write the review note', "UPDATE catalog.products SET moderation_note = 'fine' WHERE id = $1", [pAdraft]);
  await expectWorks('a verified seller sends its draft for review', "UPDATE catalog.products SET status = 'pending_review' WHERE id = $1", [pAdraft]);
  await expectRefused('a seller cannot approve its own product', "UPDATE catalog.products SET status = 'active', reviewed_by = $2 WHERE id = $1", [pAdraft, uA]);
  await as('app_service', null, uAdm);
  await expectRefused('staff cannot decide a product without naming the admin', "UPDATE catalog.products SET status = 'active' WHERE id = $1", [pAdraft]);
  await expectRefused('a verification officer cannot decide a product', "UPDATE catalog.products SET status = 'active', reviewed_by = $2 WHERE id = $1", [pAdraft, uO]);
  await expectRefused("an admin who belongs to the seller cannot decide its product", "UPDATE catalog.products SET status = 'active', reviewed_by = $2 WHERE id = $1", [pAdraft, uAdmA]);
  try {
    await q("UPDATE catalog.products SET status = 'rejected', reviewed_by = $2 WHERE id = $1", [pAdraft, uAdm]);
    bad('a send-back needs a note', 'it was accepted');
  } catch (e) { if (/needs a note/.test(e.message)) ok('a send-back needs a note'); else bad('a send-back needs a note', 'wrong error: ' + e.message); }
  await expectWorks('an admin sends the product back with a note',
    "UPDATE catalog.products SET status = 'rejected', reviewed_by = $2, moderation_note = 'Add a photo of the label.' WHERE id = $1", [pAdraft, uAdm]);
  await as('app_user', A, uA);
  await expectWorks('the seller sends it again, which clears the note',
    "UPDATE catalog.products SET status = 'pending_review', moderation_note = NULL WHERE id = $1", [pAdraft]);
  await as('app_service', null, uAdm);
  await expectWorks('an admin outside the seller approves it', "UPDATE catalog.products SET status = 'active', reviewed_by = $2 WHERE id = $1", [pAdraft, uAdm]);
  const decided = await one('SELECT status, moderation_note, reviewed_by, reviewed_at IS NOT NULL AS stamped FROM catalog.products WHERE id = $1', [pAdraft]);
  if (decided.status === 'active' && decided.moderation_note === null && decided.reviewed_by === uAdm && decided.stamped) ok('the approval records the admin and the time');
  else bad('the approval records the admin and the time', JSON.stringify(decided));
  await expectRefused('a listed product is not sent back outside review', "UPDATE catalog.products SET status = 'rejected', reviewed_by = $2, moderation_note = 'x' WHERE id = $1", [pAdraft, uAdm]);
  await expectRefused('the reviewer of a decided product cannot be rewritten', 'UPDATE catalog.products SET reviewed_by = $2 WHERE id = $1', [pAdraft, uAdmA]);

  await as(null);
  console.log('\n' + passed + ' RLS checks passed, ' + failures.length + ' failed');
  if (failures.length) { console.log(failures.join('\n')); process.exit(1); }
})().catch((e) => { console.error('crash', e); process.exit(2); });
