// Seeds the R1 demo world into a freshly migrated database (Sprint 1 task 9; Test Plan 3.2; SRS 10.2).
//
//   DATABASE_URL=postgres://... pnpm --filter @mercado-atlas/db seed
//
// Run it as the role that ran the migrations. Ids come from names and prices from a seeded generator,
// so every run builds the same world and results compare between runs (Test Plan 3.2). Only timestamps
// follow the clock, so trust scores decay as they would in real use. It refuses any database that already
// holds users or organisations: reset by recreating the database and migrating again.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { CATEGORIES, CONTRACT, ORGANISATIONS, PEOPLE, POLICY_VERSION, STAFF } from './world.mjs';

const DAY = 86_400_000;

// A stable uuid for a name (version 5 layout over sha256), so ids survive a re-seed.
export function sid(name) {
  const h = createHash('sha256').update(`mercado-atlas-seed:${name}`).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// mulberry32: small, fast and the same on every machine.
function generator(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

// Whole francs, rounded to the nearest 50 as shelf prices are.
const rwf = (x) => Math.max(50, Math.round(x / 50) * 50);

const email = (name) =>
  `${name.toLowerCase().normalize('NFD').replace(/[^a-z ]/g, '').trim().replace(/\s+/g, '.')}@example.test`;

export async function seed(db, { now = new Date() } = {}) {
  const at = (daysAgo) => new Date(now.getTime() - daysAgo * DAY).toISOString();
  const later = (days) => new Date(now.getTime() + days * DAY).toISOString();
  const q = (sql, params = []) => db.query(sql, params);

  const existing = (await q(
    `SELECT (SELECT count(*) FROM identity.users)::int + (SELECT count(*) FROM identity.organisations)::int AS n`,
  )).rows[0].n;
  if (existing > 0) {
    throw new Error('The database already holds users or organisations. The seed only runs on a freshly migrated database.');
  }
  const halfLife = Number((await q(`SELECT setting_value FROM platform.settings WHERE setting_key = 'trust.half_life_days'`)).rows[0]?.setting_value ?? 180);

  const user = Object.fromEntries(PEOPLE.map(([key]) => [key, sid(`user:${key}`)]));
  const org = Object.fromEntries(ORGANISATIONS.map((o) => [o.key, sid(`org:${o.key}`)]));

  // People, with the consents sign-up records (NFR-CMP-01).
  for (const [key, name, locale] of PEOPLE) {
    await q(`INSERT INTO identity.users (id, email, full_name, locale, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5)`,
      [user[key], email(name), name, locale, at(800)]);
    for (const purpose of ['terms', 'privacy']) {
      await q(`INSERT INTO identity.consents (user_id, purpose, policy_version, granted, recorded_at) VALUES ($1, $2, $3, true, $4)`,
        [user[key], purpose, POLICY_VERSION, at(800)]);
    }
  }
  for (const [key, role] of STAFF) {
    await q(`INSERT INTO identity.staff_roles (user_id, role, granted_at) VALUES ($1, $2, $3)`, [user[key], role, at(800)]);
  }

  // Organisations in every verification status, with their case history, audit rows and trust.
  const audit = (actor, action, subject, details) =>
    q(`INSERT INTO platform.audit_log (actor_user_id, action, subject_type, subject_id, details) VALUES ($1, $2, 'organisation', $3, $4::jsonb)`,
      [user[actor], action, subject, JSON.stringify({ ...details, source: 'seed' })]);

  for (const o of ORGANISATIONS) {
    const id = org[o.key];
    const wasVerified = o.status === 'verified' || o.status === 'suspended';
    await q(
      `INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, trade_name, district, sector,
         verification_status, verified_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
      // Every organisation starts unverified; its cases and any suspension set the status (migration 13).
      [id, o.kind, o.seller !== undefined, o.seller ?? null, o.legal, o.trade, o.district, o.sector,
        'unverified', null, at((o.ageDays ?? 30) + 10)],
    );
    for (const [member, role] of o.members) {
      await q(`INSERT INTO identity.memberships (id, organisation_id, user_id, role, status, created_at) VALUES ($1, $2, $3, $4, 'active', $5)`,
        [sid(`membership:${o.key}:${member}`), id, user[member], role, at((o.ageDays ?? 30) + 10)]);
    }

    const caseId = sid(`case:${o.key}`);
    if (wasVerified) {
      await q(`INSERT INTO identity.verification_cases (id, organisation_id, level, status, submitted_at, due_at, decided_at, decided_by)
               VALUES ($1, $2, $3, 'approved', $4, $5, $6, $7)`,
        [caseId, id, o.level, at(o.ageDays + 1), at(o.ageDays), at(o.ageDays + 0.5), user.officer]);
      await audit('officer', 'organisation.verified', id, { level: o.level, case_id: caseId });
    } else if (o.status === 'pending') {
      await q(`INSERT INTO identity.verification_cases (id, organisation_id, level, status, submitted_at, due_at)
               VALUES ($1, $2, $3, 'pending', $4, $5)`,
        [caseId, id, o.level, at(0.125), later(0.875)]);
    } else if (o.status === 'rejected') {
      await q(`INSERT INTO identity.verification_cases (id, organisation_id, level, status, submitted_at, due_at, decided_at, decided_by, decision_reason)
               VALUES ($1, $2, $3, 'rejected', $4, $5, $6, $7, $8)`,
        [caseId, id, o.level, at(6), at(5), at(5.5), user.officer, o.reason]);
      await audit('officer', 'organisation.rejected', id, { level: o.level, case_id: caseId, reason: o.reason });
    }
    if (o.status === 'suspended') {
      await q(`SELECT identity.suspend_organisation($1, $2, $3)`, [id, o.reason, user.admin]);
      await audit('admin', 'organisation.suspended', id, { reason: o.reason });
    }

    // Trust events, then the score the schema computes from them with its decay (FR-PLT trust decay).
    if (o.trust !== undefined) {
      const events = [['verified', 40, o.ageDays]];
      for (let i = 0; i < 5; i++) events.push(['on_time_delivery', 6, Math.max(1, o.ageDays - 10 - i * 7)]);
      if (o.status === 'suspended') events.push(['suspension', -40, 10]);
      for (const [type, weight, daysAgo] of events) {
        await q(`INSERT INTO identity.trust_events (subject_type, subject_id, event_type, weight, occurred_at) VALUES ('organisation', $1, $2, $3, $4)`,
          [id, type, weight, at(daysAgo)]);
      }
      // Tier stays the schema default: the documents set no score thresholds for tiers yet.
      await q(`INSERT INTO identity.trust_scores (subject_type, subject_id, score, computed_at)
               VALUES ('organisation', $1, identity.compute_trust_score('organisation', $1, $2), $3)`,
        [id, halfLife, now.toISOString()]);
    }
  }

  // Catalogue: 20 categories, 10 products each. Verified sellers publish; the verification lock keeps
  // everyone else's listings in draft, and a suspended seller's listings are paused.
  const random = generator(20261208);
  const sellers = Object.fromEntries(ORGANISATIONS.map((o) => [o.key, o]));
  const counts = { variants: 0, prices: 0, stocked: 0, orders: 0 };
  // What each verified seller lists, for the sample orders below.
  const listed = {};
  for (const [index, [slug, name, sellerKey, unit, base, products]] of CATEGORIES.entries()) {
    const categoryId = sid(`category:${slug}`);
    await q(`INSERT INTO catalog.categories (id, slug, name, sort_order) VALUES ($1, $2, $3, $4)`, [categoryId, slug, name, (index + 1) * 10]);
    const seller = sellers[sellerKey];
    const contract = sellerKey === CONTRACT.supplier;
    const channels = contract ? ['b2c', 'b2b', 'b2e'] : ['b2c', 'b2b'];
    const stockedBy = sellerKey === 'ikaze' ? user.ikaze_clerk : user[seller.members[0][0]];

    for (const [i, title] of products.entries()) {
      const productId = sid(`product:${slug}:${i}`);
      let status = 'draft';
      if (seller.status === 'verified') status = i === 9 ? 'draft' : 'active';
      else if (seller.status === 'suspended') status = 'paused';
      await q(
        `INSERT INTO catalog.products (id, seller_org_id, category_id, title, description, status, channels, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
        [productId, org[sellerKey], categoryId, title, `${title}, sold by ${seller.trade} in ${seller.sector}, ${seller.district}.`,
          status, channels, at(30 - i)],
      );

      const single = rwf(base * (0.6 + random()));
      const variants = [{ suffix: 'S', options: { pack: 'single' }, pack: 1, price: single }];
      if (i % 3 === 0) variants.push({ suffix: 'C10', options: { pack: 'carton of 10' }, pack: 10, price: rwf(single * 10 * 0.95) });

      for (const v of variants) {
        const variantId = sid(`variant:${slug}:${i}:${v.suffix}`);
        const sku = `${sellerKey.slice(0, 3).toUpperCase()}-${slug.toUpperCase()}-${String(i + 1).padStart(2, '0')}-${v.suffix}`;
        await q(`INSERT INTO catalog.variants (id, product_id, sku, option_values, unit, pack_size) VALUES ($1, $2, $3, $4::jsonb, $5, $6)`,
          [variantId, productId, sku, JSON.stringify(v.options), unit, v.pack]);
        counts.variants += 1;
        if (status === 'active') {
          (listed[sellerKey] ??= []).push({ variantId, sku, title, b2c: v.price, b2b: rwf(v.price * 0.92), b2e: contract ? rwf(v.price * 0.9) : null });
        }

        // List prices per channel, B2B breaks at 10 and 50, and the enterprise's contract price (DB spec 4.1).
        const rules = [
          ['b2c', null, 1, v.price, null],
          ['b2b', null, 1, rwf(v.price * 0.92), null],
          ['b2b', null, 10, rwf(v.price * 0.88), null],
          ['b2b', null, 50, rwf(v.price * 0.82), null],
        ];
        if (contract) {
          rules.push(['b2e', null, 1, rwf(v.price * 0.9), null]);
          rules.push(['b2e', org[CONTRACT.buyer], 1, rwf(v.price * (1 - CONTRACT.discountBp / 10_000)), later(CONTRACT.days)]);
        }
        for (const [channel, buyer, minQty, price, validTo] of rules) {
          await q(`INSERT INTO catalog.price_rules (id, variant_id, channel, buyer_org_id, min_qty, unit_price, valid_from, valid_to)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [sid(`price:${variantId}:${channel}:${buyer ?? '-'}:${minQty}`), variantId, channel, buyer, minQty, price, at(30), validTo]);
          counts.prices += 1;
        }

        // Opening stock goes in as a movement, so on_hand always equals the sum of movements (DB spec 4.2).
        // Product 8 sits below its reorder point and product 7 is sold out, for low-stock alerts.
        const reorder = contract ? 20 : 10;
        const onHand = i === 7 ? 0 : i === 8 ? 5 : 20 + Math.floor(random() * 380);
        await q(`INSERT INTO catalog.stock_items (variant_id, on_hand, reorder_point, updated_at) VALUES ($1, $2, $3, $4)`,
          [variantId, onHand, reorder, at(20)]);
        if (onHand > 0) {
          await q(`INSERT INTO catalog.stock_movements (variant_id, delta, reason, note, created_by, created_at) VALUES ($1, $2, 'receive', 'Opening stock', $3, $4)`,
            [variantId, onHand, stockedBy, at(20)]);
          counts.stocked += 1;
        }
      }
    }
  }

  // Sample orders for the seller dashboard (ADR 0009, decided 21 December 2026): orders and their lines only,
  // with references starting DEMO-. They carry no payment and no ledger entries, and they do not move stock:
  // checkout (Sprint 7) and payments (Sprint 8) replace them with real orders. Each verified seller gets twelve
  // over the last 28 days, in every status the seller sees, across the channels it sells in.
  const orderRandom = generator(20261221);
  const acceptHours = Number((await q(`SELECT setting_value FROM platform.settings WHERE setting_key = 'order.accept_window_hours'`)).rows[0]?.setting_value ?? 24);
  const STATUSES = ['completed', 'completed', 'delivered', 'shipped', 'packed', 'accepted', 'paid', 'paid', 'placed', 'cancelled', 'refunded', 'completed'];
  const HOUR = 3_600_000;
  const iso = (ms) => new Date(ms).toISOString();
  for (const sellerKey of Object.keys(listed).sort()) {
    const items = listed[sellerKey];
    const channels = sellerKey === CONTRACT.supplier ? ['b2c', 'b2b', 'b2e'] : ['b2c', 'b2b'];
    for (const [j, status] of STATUSES.entries()) {
      counts.orders += 1;
      const orderId = sid(`order:${sellerKey}:${j}`);
      const channel = channels[j % channels.length];
      const [buyerUser, buyerOrg] = channel === 'b2c' ? [user.shopper, null] : channel === 'b2b' ? [user.cafe_buyer, org.cafe] : [user.hotel_procurement, org[CONTRACT.buyer]];
      const placed = now.getTime() - Math.round((j * 27) / 11) * DAY - Math.floor(orderRandom() * 10) * HOUR - HOUR;
      const lines = [];
      for (let n = 0, count = 1 + Math.floor(orderRandom() * 3); n < count; n++) {
        const item = items[(j * 3 + n * 7) % items.length];
        if (lines.some((l) => l.item === item)) continue;
        lines.push({ item, qty: 1 + Math.floor(orderRandom() * 6) });
      }
      const subtotal = lines.reduce((t, l) => t + l.qty * l.item[channel], 0);
      const paid = status !== 'placed' && status !== 'cancelled';
      await q(
        `INSERT INTO orders.orders (id, reference, channel, buyer_user_id, buyer_org_id, seller_org_id, status, subtotal, total, accept_by, placed_at, paid_at, completed_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10, $11, $12, $13)`,
        [orderId, `DEMO-${String(counts.orders).padStart(6, '0')}`, channel, buyerUser, buyerOrg, org[sellerKey], status, subtotal,
          iso(placed + acceptHours * HOUR), iso(placed), paid ? iso(placed + HOUR / 2) : null, status === 'completed' ? iso(placed + 3 * DAY) : null,
          iso(status === 'completed' ? placed + 3 * DAY : placed + HOUR)],
      );
      for (const [n, l] of lines.entries()) {
        await q(`INSERT INTO orders.order_lines (id, order_id, variant_id, title, sku, qty, unit_price, line_total) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [sid(`order-line:${sellerKey}:${j}:${n}`), orderId, l.item.variantId, l.item.title, l.item.sku, l.qty, l.item[channel], l.qty * l.item[channel]]);
      }
    }
  }

  return {
    users: PEOPLE.length,
    organisations: ORGANISATIONS.length,
    categories: CATEGORIES.length,
    products: CATEGORIES.reduce((n, c) => n + c[5].length, 0),
    ...counts,
  };
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('Set DATABASE_URL to the freshly migrated database to seed.');
    process.exit(1);
  }
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url, application_name: 'mercado-atlas-seed' });
  await client.connect();
  try {
    await client.query('BEGIN');
    const summary = await seed(client);
    await client.query('COMMIT');
    console.log('seeded:', Object.entries(summary).map(([k, v]) => `${v} ${k}`).join(', '));
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(`seed failed, nothing written: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
