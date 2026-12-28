// Seeds two fresh PGlite databases and checks the R1 demo world (Test Plan 3.2, SRS 10.2): the personas
// and organisations it promises, Kigali locations, RWF prices, the verification lock, stock that matches
// its movements, decayed trust, an intact audit chain, and the same world on every run.
import { PGlite } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { seed } from '../seed/seed.mjs';

const dir = fileURLToPath(new URL('../schema', import.meta.url));
let passed = 0;
const failures = [];
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failures.push(`${name}: ${detail}`);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' -> ' + detail}`);
};

async function freshDb() {
  const db = await PGlite.create();
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) await db.exec(readFileSync(`${dir}/${f}`, 'utf8'));
  return db;
}

// Everything that should not change between runs: ids, names, statuses, prices and stock, not times.
async function fingerprint(db) {
  const parts = [];
  for (const sql of [
    'SELECT id, email, full_name, locale FROM identity.users ORDER BY id',
    'SELECT id, kind, is_seller, seller_tier, legal_name, district, sector, verification_status FROM identity.organisations ORDER BY id',
    'SELECT id, organisation_id, user_id, role FROM identity.memberships ORDER BY id',
    'SELECT id, slug FROM catalog.categories ORDER BY id',
    'SELECT id, seller_org_id, category_id, title, status, channels FROM catalog.products ORDER BY id',
    'SELECT id, sku, pack_size FROM catalog.variants ORDER BY id',
    'SELECT id, channel, buyer_org_id, min_qty, unit_price FROM catalog.price_rules ORDER BY id',
    'SELECT variant_id, on_hand, reorder_point FROM catalog.stock_items ORDER BY variant_id',
    'SELECT id, reference, channel, seller_org_id, status, total FROM orders.orders ORDER BY id',
    'SELECT id, order_id, variant_id, qty, unit_price, line_total FROM orders.order_lines ORDER BY id',
  ]) parts.push(JSON.stringify((await db.query(sql)).rows));
  return createHash('sha256').update(parts.join('\n')).digest('hex');
}

const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];

const a = await freshDb();
const b = await freshDb();
try {
  const summary = await seed(a);
  check('the seed runs on a freshly migrated database', true);
  console.log(`  (${Object.entries(summary).map(([k, v]) => `${v} ${k}`).join(', ')})`);
  await seed(b);
  check('two runs build the same world', (await fingerprint(a)) === (await fingerprint(b)));

  try {
    await seed(a);
    check('a second run on the same database is refused', false, 'it ran');
  } catch (e) {
    check('a second run on the same database is refused', /already holds/.test(e.message), e.message);
  }

  // Personas: one per account type and role (Test Plan 3.2, TC-PLT-04).
  const roles = (await a.query(`SELECT DISTINCT m.role, o.kind, o.is_seller FROM identity.memberships m JOIN identity.organisations o ON o.id = m.organisation_id`)).rows;
  const has = (role, pred) => roles.some((r) => r.role === role && pred(r));
  check('seller personas: owner, manager, stock clerk, finance', ['owner', 'manager', 'stock_clerk', 'finance'].every((r) => has(r, (x) => x.is_seller)));
  check('business buyer personas: owner, buyer, accountant', ['owner', 'buyer', 'accountant'].every((r) => has(r, (x) => x.kind === 'business' && !x.is_seller)));
  check('enterprise personas: requester, approver, procurement officer, finance viewer',
    ['requester', 'approver', 'procurement_officer', 'finance_viewer'].every((r) => has(r, (x) => x.kind === 'enterprise')));
  const staff = (await a.query('SELECT role FROM identity.staff_roles ORDER BY role')).rows.map((r) => r.role);
  check('staff personas: verification officer, support agent, admin', JSON.stringify(staff) === JSON.stringify(['admin', 'support_agent', 'verification_officer']), staff.join(','));
  check('a shopper with no organisation',
    (await one(a, `SELECT count(*)::int AS n FROM identity.users u WHERE NOT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.user_id = u.id) AND NOT EXISTS (SELECT 1 FROM identity.staff_roles s WHERE s.user_id = u.id)`)).n === 1);

  // Synthetic contact details only (Test Plan 3.1, NFR-CMP-04).
  check('every user has an example.test email and no phone number',
    (await one(a, `SELECT count(*)::int AS n FROM identity.users WHERE email NOT LIKE '%@example.test' OR phone_e164 IS NOT NULL`)).n === 0);
  check('every user consented to the terms and privacy notice (NFR-CMP-01)',
    (await one(a, `SELECT count(*)::int AS n FROM identity.users u WHERE (SELECT count(DISTINCT purpose) FROM identity.consents c WHERE c.user_id = u.id AND c.granted AND c.purpose IN ('terms', 'privacy')) <> 2`)).n === 0);

  // Organisations in each verification status (Test Plan 3.2, TC-PLT-09).
  const statuses = (kindSql) => a.query(`SELECT DISTINCT verification_status AS s FROM identity.organisations WHERE ${kindSql}`).then((r) => r.rows.map((x) => x.s).sort().join(','));
  const all = 'pending,rejected,suspended,unverified,verified';
  check('sellers in every verification status', (await statuses('is_seller')) === all, await statuses('is_seller'));
  check('enterprises in every verification status', (await statuses(`kind = 'enterprise'`)) === all, await statuses(`kind = 'enterprise'`));
  check('every organisation is in a Kigali district',
    (await one(a, `SELECT count(*)::int AS n FROM identity.organisations WHERE district NOT IN ('Gasabo', 'Kicukiro', 'Nyarugenge') OR sector IS NULL`)).n === 0);
  check('rejected cases carry a written reason',
    (await one(a, `SELECT count(*)::int AS n FROM identity.verification_cases WHERE status = 'rejected' AND decision_reason IS NULL`)).n === 0);
  check('a pending case is still inside its service level',
    (await one(a, `SELECT count(*)::int AS n FROM identity.verification_cases WHERE status = 'pending' AND due_at > now()`)).n >= 1);

  // Trust decays (Test Plan 3.2: one organisation with a decayed trust score).
  const trust = (await a.query(`SELECT o.trade_name, t.score FROM identity.trust_scores t JOIN identity.organisations o ON o.id = t.subject_id ORDER BY t.score`)).rows;
  const decayed = trust.find((t) => t.trade_name === 'Umucyo Electronics');
  const fresh = trust.find((t) => t.trade_name === 'Ikaze Hardware');
  check('one seller has a decayed trust score', decayed !== undefined && fresh !== undefined && decayed.score < 15 && fresh.score > 40,
    JSON.stringify({ decayed, fresh }));

  // Catalogue (Test Plan 3.2 functional catalogue).
  const cat = await one(a, `SELECT (SELECT count(*) FROM catalog.categories)::int AS categories, (SELECT count(*) FROM catalog.products)::int AS products`);
  check('20 categories and 200 products', cat.categories === 20 && cat.products === 200, JSON.stringify(cat));
  check('only verified sellers have active listings (verification lock)',
    (await one(a, `SELECT count(*)::int AS n FROM catalog.products p JOIN identity.organisations o ON o.id = p.seller_org_id WHERE p.status = 'active' AND o.verification_status <> 'verified'`)).n === 0);
  check('a suspended seller\'s listings are paused',
    (await one(a, `SELECT count(*)::int AS n FROM catalog.products p JOIN identity.organisations o ON o.id = p.seller_org_id WHERE o.verification_status = 'suspended' AND p.status <> 'paused'`)).n === 0);
  check('every price is whole RWF above zero',
    (await one(a, `SELECT count(*)::int AS n FROM catalog.price_rules WHERE currency <> 'RWF' OR unit_price <= 0 OR unit_price % 50 <> 0`)).n === 0);
  check('every variant has a B2C list price',
    (await one(a, `SELECT count(*)::int AS n FROM catalog.variants v WHERE NOT EXISTS (SELECT 1 FROM catalog.price_rules r WHERE r.variant_id = v.id AND r.channel = 'b2c' AND r.buyer_org_id IS NULL)`)).n === 0);
  check('B2B tier prices fall as the quantity rises',
    (await one(a, `SELECT count(*)::int AS n FROM catalog.price_rules r1 JOIN catalog.price_rules r2 ON r2.variant_id = r1.variant_id AND r2.channel = 'b2b' AND r2.buyer_org_id IS NULL AND r2.min_qty > r1.min_qty
                    WHERE r1.channel = 'b2b' AND r1.buyer_org_id IS NULL AND r2.unit_price > r1.unit_price`)).n === 0);
  check('the enterprise holds B2E contract prices below the B2E list price',
    (await one(a, `SELECT count(*)::int AS n FROM catalog.price_rules c JOIN catalog.price_rules l ON l.variant_id = c.variant_id AND l.channel = 'b2e' AND l.buyer_org_id IS NULL AND l.min_qty = 1
                    WHERE c.channel = 'b2e' AND c.buyer_org_id IS NOT NULL AND c.unit_price < l.unit_price AND c.valid_to > now()`)).n > 0);
  // The pricing service's lookup (DB spec 4.1): the buyer's own price first, then the deepest break.
  const lookup = (channel, variant, qty, buyer) => one(a, `SELECT unit_price::int AS p FROM catalog.price_rules
      WHERE variant_id = $1 AND channel = $2 AND min_qty <= $3 AND (buyer_org_id = $4 OR buyer_org_id IS NULL)
        AND valid_from <= now() AND (valid_to IS NULL OR valid_to > now())
      ORDER BY (buyer_org_id IS NOT NULL) DESC, min_qty DESC LIMIT 1`, [variant, channel, qty, buyer]).then((r) => r?.p);
  const sample = await one(a, `SELECT v.id AS variant, (SELECT id FROM identity.organisations WHERE trade_name = 'Imena Hotel') AS hotel,
      (SELECT id FROM identity.organisations WHERE trade_name = 'Kimihurura Cafe') AS cafe
    FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id WHERE 'b2e' = ANY (p.channels) ORDER BY v.id LIMIT 1`);
  const listB2e = await lookup('b2e', sample.variant, 1, sample.cafe);
  const contractB2e = await lookup('b2e', sample.variant, 1, sample.hotel);
  const b2b = await Promise.all([1, 10, 50].map((n) => lookup('b2b', sample.variant, n, sample.cafe)));
  check('the price lookup gives the enterprise its contract price and others the list price',
    contractB2e < listB2e && b2b[0] > b2b[1] && b2b[1] > b2b[2], JSON.stringify({ listB2e, contractB2e, b2b }));
  check('on hand equals the sum of stock movements',
    (await one(a, `SELECT count(*)::int AS n FROM catalog.stock_items s WHERE s.on_hand <> COALESCE((SELECT sum(delta) FROM catalog.stock_movements m WHERE m.variant_id = s.variant_id), 0)`)).n === 0);
  check('some items are sold out or below their reorder point',
    (await one(a, `SELECT count(*)::int AS n FROM catalog.stock_items WHERE on_hand <= reorder_point`)).n > 0);

  // Verification decisions are privileged actions (FR-PLT-45).
  check('verification decisions are in the audit log',
    (await one(a, `SELECT count(*)::int AS n FROM platform.audit_log WHERE action IN ('organisation.verified', 'organisation.rejected', 'organisation.suspended')`)).n
      === (await one(a, `SELECT count(*)::int AS n FROM identity.organisations WHERE verification_status IN ('verified', 'rejected', 'suspended')`)).n
      + (await one(a, `SELECT count(*)::int AS n FROM identity.organisations WHERE verification_status = 'suspended'`)).n);
  // Sample orders for the seller dashboard (ADR 0009): verified sellers only, totals that add up, no payments.
  const orders = await one(a, `SELECT count(*)::int AS n, count(DISTINCT seller_org_id)::int AS sellers,
      bool_and(o.reference LIKE 'DEMO-%') AS marked,
      bool_and(s.verification_status = 'verified') AS verified,
      bool_and(o.total = (SELECT sum(l.line_total) FROM orders.order_lines l WHERE l.order_id = o.id)) AS add_up,
      bool_and(NOT EXISTS (SELECT 1 FROM orders.order_lines l WHERE l.order_id = o.id AND l.line_total <> l.qty * l.unit_price)) AS lines_add_up,
      bool_and((o.paid_at IS NULL) = (o.status IN ('placed', 'cancelled'))) AS paid_stamped
    FROM orders.orders o JOIN identity.organisations s ON s.id = o.seller_org_id`);
  check('sample orders for the verified sellers, marked DEMO-', orders.n === 48 && orders.sellers === 4 && orders.marked && orders.verified, JSON.stringify(orders));
  check('sample order totals equal their lines, in whole RWF', orders.add_up && orders.lines_add_up, JSON.stringify(orders));
  check('only orders past payment carry a paid time', orders.paid_stamped, JSON.stringify(orders));
  const money = await one(a, `SELECT (SELECT count(*) FROM payments.payments)::int + (SELECT count(*) FROM payments.ledger_entries)::int AS n`);
  check('sample orders carry no payments or ledger entries until Sprint 8', money.n === 0, JSON.stringify(money));
  check('the audit chain is intact after seeding', (await one(a, 'SELECT platform.audit_first_break() AS b')).b === null);

  // The demo is visible through RLS the way a visitor would see it (ADR 0003).
  await a.exec('SET ROLE app_public');
  const visible = await one(a, `SELECT count(*)::int AS n FROM catalog.products`);
  await a.exec('RESET ROLE');
  const activeB2c = await one(a, `SELECT count(*)::int AS n FROM catalog.products WHERE status = 'active' AND 'b2c' = ANY (channels)`);
  check('a visitor sees exactly the active B2C listings', visible.n === activeB2c.n && visible.n > 0, `${visible.n} vs ${activeB2c.n}`);
} catch (e) {
  check('the seed runs', false, e.stack ?? e.message);
} finally {
  await a.close();
  await b.close();
}

console.log(`\nseed checks: ${failures.length === 0 ? `${passed} passed` : `${failures.length} failed`}`);
process.exit(failures.length === 0 ? 0 : 1);
