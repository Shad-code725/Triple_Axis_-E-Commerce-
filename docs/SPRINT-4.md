# Sprint 4 (Release R1, catalogue and Business Console)

From Project Plan 4.1: categories, products, variants, channel visibility, dashboard, inventory labelling, responsive layout.
Requirements: FR-PLT-14, FR-PLT-16, FR-SEL-01, FR-SEL-02, FR-INT-01, NFR-SEC-02.
Closes with: TC-PLT-14, TC-PLT-16, TC-SEL-01, TC-SEL-02 and TC-INT-01 passing.
Sources: SRS 3.3 (catalogue) and 6 (seller); Architecture 3 (Catalog and Reporting modules) and 5.1 (uploads); DB spec 3.2 (catalog schema), 10.1 (file uploads) and 11 (endpoint catalogue); Test Plan 5.1 and 5.5.
Decisions: ADR 0009 (unit cost, dashboard on seeded orders, product images, category administration, what this sprint leaves to Sprint 6).

## Engineering tasks
1. **Migration 17, catalogue rules.**
   - `catalog.variant_costs`: the seller's unit cost per variant, in integer RWF. Only the seller's own organisation and the service role can read it; the public role has no grant (ADR 0009).
   - `catalog.product_images`: images of a product in order, each pointing to a checked file in the public images bucket.
   - Categories: a parent cannot be the category itself or one of its descendants; `required_attributes` must be a list of attribute definitions (ADR 0009); only admins change categories, through definer functions that write the audit log.
   - Sending a product for review needs every required attribute of its category (TC-PLT-16) and at least one active variant with an RWF price in each of the product's channels (FR-PLT-14).
   - RLS on the new tables, schema and RLS checks.
   - Built: `db/schema/17_catalogue.sql`, with 25 schema checks and 21 RLS checks.
2. **Categories (FR-PLT-16; TC-PLT-16).**
   - `GET /catalog/categories` returns the active tree.
   - Admin routes to create a category, edit it (name, parent, order, required attributes) and turn it off; each is audited.
   - A product missing a required attribute cannot be submitted (422 that names the attribute).
   - Built: `apps/api/src/catalog` (`GET /catalog/categories`, and `GET`, `POST /staff/categories` and `PATCH /staff/categories/{id}` with If-Match), with `categories.test.ts`; the admin screen `/admin/categories` (tree, add, change, turn off, required details) with `e2e/catalog.spec.ts`. The 422 on submit comes with the product routes in task 3; the database rule is in migration 17. `GET /staff/categories` was added so the admin screen can show turned-off categories.
3. **Seller products (FR-PLT-14; TC-PLT-14).**
   - `GET/POST /seller/products`, `PATCH /seller/products/{id}`, `POST /seller/products/{id}/submit`, `POST /seller/products/{id}/variants`, `PATCH /seller/variants/{id}`.
   - Each variant carries its unit of sale, its RWF price (one list price, stored as a price rule per visible channel), its opening stock (a `receive` movement) and its unit cost.
   - Channel visibility is `b2c`, `b2b`, `b2e`; an unknown channel is a 422.
   - Images: upload through the checked upload path (type, size, malware scan, re-encoding that strips location metadata), then attach to the product.
   - The verification lock answers `verification_required` on submit for an unverified seller (ADR 0008).
   - Built (routes; images follow as task 3b): `apps/api/src/catalog/products.*`, with `products.test.ts` (8 tests: channels, attribute values, variants with price, opening stock and unit cost, the 422 on submit, If-Match, the verification lock, the audit row, no change once in review, one seller never reaching another's products). `GET /seller/products/{id}` was added so the console can open one product. Choices recorded in ADR 0009: only a draft or a rejected product changes; sending for review is audited, draft edits are not; attribute values are checked against the category; a unit cost can be changed but not removed.
   - Built (images, task 3b): `POST /uploads` with purpose `product_image`, then `POST /seller/products/{id}/images`, which runs the ADR 0008 checks (JPEG, PNG or WebP from the bytes, 5 MB, checksum, malware scan, re-encoding that drops EXIF and location) and keeps the photo in `mercado-uploads`; `PATCH` (description, place in the order) and `DELETE` on `/seller/products/{id}/images/{imageId}`; the seller's own `GET` of a photo; the public `GET /catalog/images/{id}`, which answers only for a product the caller may see. `apps/api/src/catalog/images.*`, with `images.test.ts` (8 tests).
4. **Stock and inventory value (FR-SEL-02; TC-SEL-02).**
   - `GET /seller/stock`: on hand, reserved, available, reorder point and a low-stock flag per variant.
   - Inventory value = the sum of on-hand quantity × unit cost, labelled "Stock you own". A variant with no unit cost is listed as not counted, never guessed.
   - No route, screen or field calls it platform-held stock; a test searches the web app and the API responses for the phrase.
   - Built: `GET /seller/stock` (`apps/api/src/catalog/stock.*`) with `stock.test.ts` (8 tests: the levels and flags of a hand-computed seller, seller-owned stock = 704 000 RWF with one variant not counted, paging with the total kept, `low=true`, buyer and accountant refused, another seller's stock never shown, the phrase absent from the response and from the web and API source). The screen comes in task 6, with its own check of the phrase. Also corrected here: the product routes from task 3 and the route matrix let a seller organisation's buyer and accountant in; DB spec section 11 limits "Seller" to owner, manager, stock_clerk and finance.
5. **Dashboard (FR-SEL-01; TC-SEL-01).**
   - One route for the seller's dashboard (ADR 0009): revenue trend by day, orders by status, channel mix, top products, low-stock alerts and the order queue.
   - It reads paid and placed orders from the orders schema through the Orders module's interface; until checkout ships (Sprint 7), the demo world seeds sample orders.
   - TC-SEL-01: the figures for a seeded seller equal a total computed by hand in the test.
   - Built: `GET /seller/dashboard?days=30` (1 to 90 days) in `apps/api/src/reporting`, reading orders through `apps/api/src/orders` (`SellerOrdersReader`) and products and stock through the Catalog module. `dashboard.test.ts` (7 tests: revenue of 490 000 RWF computed by hand from nine orders, refunded, cancelled, unpaid and out-of-window orders left out; the trend by Kigali day; orders by status, channel mix and top products; low-stock alerts and the queue with deadlines; a 7-day window; every member of the seller organisation and sellers only; another seller's figures never shown) and `dashboard.seed.test.ts` (the seeded Ikaze Hardware's dashboard agrees with its seeded orders). The demo world seeds 12 sample orders for each verified seller over the last 28 days, with 4 seed checks.
6. **Business Console screens (FR-INT-01; TC-INT-01).**
   - `/console`: the dashboard. `/console/products`: the list by status. `/console/products/new` and `/console/products/{id}`: the product editor with variants, prices, stock, unit cost and images. `/console/stock`: stock levels and inventory value.
   - Unverified sellers can prepare drafts; the submit button explains the lock and links to `/get-verified`.
   - Admin: `/admin/categories`, the category tree and required attributes.
   - e2e tests at 360 px with the axe scan; TC-INT-01 runs over every screen built so far.
   - Built: the console shell (`components/site/console-shell.tsx`: sign-in when signed out, the seller organisation chosen when there are several, Dashboard for every member, Products and Stock for the four seller roles); `/console` (revenue with the trend by day and a table of it, orders by status, channel mix, top products, low stock, the order queue with accept-by times, a note that the figures come from the sample orders); `/console/products` (filter by status, more on request); `/console/products/new`; `/console/products/{id}` (details and the category's required details, variants with price, opening stock, reorder point and unit cost, photos with descriptions, order and removal, and what still blocks review); `/console/stock` ("Stock you own", the not-counted variants named, low stock only). An unverified seller prepares drafts and is shown the verification lock with a link to `/get-verified` in place of **Send for review**. `e2e/console.spec.ts` (3 tests at 360 px, each screen checked for sideways scroll, 44 px controls and the axe scan: a new seller's draft through variant, photo and review, stock you own = 12 × 52 000 = 624 000 RWF and the phrase absent; the seeded Ikaze Hardware's dashboard agrees with its orders in the database, and its buyer sees only the dashboard; someone with no seller organisation is told the console is for sellers). Choices recorded in ADR 0009.
7. **Tenant isolation and audit (NFR-SEC-02; TC-PLT-45).**
   - Tests that a seller can never read or change another seller's products, variants, costs, images, stock or dashboard, through the API and through RLS.
   - The route matrix and the audit inventory cover every new route.
   - Built: `apps/api/src/tenant-isolation.test.ts` (TC-NFR-SEC-02, 7 tests). Signed in as seller A, it calls every route that reaches an organisation or another person with seller B's identifiers (B's product, variant, photo, organisation, membership, verification case and invitation, and B's photo through A's own product), each with the ETag B itself would send, and again with `X-Organisation-Id` changed to B. Every answer is 403 or 404, no body carries B's data, and a snapshot of B's rows is unchanged afterwards. A's own lists, dashboard and `/me` pages hold nothing of B's while B's own do; B's draft photo is 404 on the public route; the reads A was refused answer B. A coverage test fails when a route is added without a case or a stated reason it reaches no other tenant. Breaking the API's membership check makes it fail. Another person's upload key is refused on `storage_key` (422, `not_found`) exactly as a made-up key under someone else's id. `db/tests/test_rls.cjs` gains 11 checks (137 to 148): seller B sees nothing of A's draft, its variant, price, stock or stock records, nor A's order lines, and cannot add or change A's variants, prices, stock, stock records or photo descriptions, or move A's draft into B. The route matrix (TC-PLT-04) and the audit inventory (TC-PLT-45) already cover every route of this sprint. Enterprise and bidder routes join the suite when the RFQ routes are built.

## Decided at sprint start (product owner, 19 December 2026)
- Inventory value uses a unit cost the seller enters per variant, seen only by their own organisation (TC-SEL-02 as written).
- The dashboard is built on the orders tables now, with seeded sample orders until checkout exists.

## Proposed in ADR 0009, confirmed 19 December 2026
- Where images are kept, how many a product may have, and whether a product needs one before review.
- The shape of a required attribute.
- The admin category routes and the dashboard route, which the spec's catalogue does not list.
- That this sprint stops at "sent for review": staff review and what makes a listing live come with the moderation hold (FR-PLT-19, Sprint 6).

## Decided by the product owner, 21 December 2026
- The sample orders are orders and order lines only, marked `DEMO-`, with no payment or ledger rows; checkout and payments replace them.
- Revenue counts an order that was paid and was not cancelled or refunded afterwards; a disputed order counts until it is refunded.

## Left to later sprints (Project Plan 4.2)
- Tier prices, minimum order quantities per tier, per-buyer price lists and B2E contract prices (FR-PLT-15, FR-SEL-05; Sprint 6).
- Stock adjustments with a reason beyond the opening stock, and their history screen (FR-SEL-04; Sprint 6).
- Search and filters (FR-PLT-17; Sprint 6). CSV import (FR-PLT-18, Should).

## Waiting on others
- Privacy notice and terms texts from counsel (carried over).
- Usability participants for the Sprint 8 test.
