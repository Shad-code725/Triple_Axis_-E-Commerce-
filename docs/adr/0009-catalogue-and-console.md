# ADR 0009: Catalogue and Business Console

- Status: Accepted
- Date: 2026-12-19
- Decided by: product owner, at the start of Sprint 4
- Implements: FR-PLT-14, FR-PLT-16, FR-SEL-01, FR-SEL-02, FR-INT-01, NFR-SEC-02; tests TC-PLT-14, TC-PLT-16, TC-SEL-01, TC-SEL-02, TC-INT-01
- Follows: ADR 0003 (row-level security), ADR 0004 (API conventions), ADR 0005 (audit log), ADR 0008 (verification lock, uploads)

## Context

The documents leave these points open or in tension:
- **Unit cost.** TC-SEL-02 computes inventory value as "on-hand quantity times unit cost". FR-PLT-14 lists the product's fields with an RWF price and no cost, and the catalog schema has no cost column.
- **Dashboard before orders.** FR-SEL-01 shows revenue trend, orders and an order queue, and the Project Plan puts it in Sprint 4. Checkout is Sprint 7 and payments Sprint 8. TC-SEL-01 checks the figures "for a seeded seller".
- **Images.** FR-PLT-14 lists images among a product's fields. The schema has no table for them and the spec's catalogue no route. `mercado-uploads` was set aside for product photos in Sprint 1.
- **Category administration.** FR-PLT-16 has admins manage the category tree and required attributes. The spec lists only `GET /catalog/categories`. `catalog.categories.required_attributes` is `jsonb` with no stated shape.
- **Dashboard route.** The spec's catalogue has no seller dashboard route; the Architecture gives dashboard aggregates to the Reporting module.
- **What makes a listing live.** The spec has `POST /seller/products/{id}/submit` ("send a draft for review") and staff routes to approve or reject. FR-PLT-19 (R2, Sprint 6) holds "flagged or prohibited" listings before they are visible, which reads as if listings that are not flagged need no review.

## Decision (accepted, product owner, 19 December 2026)

- **Unit cost.** Each variant can carry a unit cost in integer RWF, entered by the seller. It lives in its own table, `catalog.variant_costs`, because the public role can read variants and a cost must never reach buyers. Only the seller's organisation and the service role read it. Inventory value is the sum of on-hand quantity × unit cost over variants that have a cost; a variant without one is shown as not counted. The figure is labelled as stock the seller owns (FR-SEL-02).
- **Dashboard on seeded orders.** The dashboard reads orders now, through the Orders module's interface. The demo world seeds sample orders so TC-SEL-01 can compare its figures with a hand-computed total. Real orders fill it once checkout exists.

## Confirmed by the product owner, 19 December 2026 (proposed by engineering)

| Question | Proposal |
|---|---|
| Images | Up to 8 per product, in order, JPEG, PNG or WebP up to 5 MB. They take the checked upload path of ADR 0008 (signed URL to quarantine, type and size check, malware scan, re-encoding that strips location metadata), then are stored unencrypted in `mercado-uploads`, since listing photos are public. A product needs no image to be sent for review |
| Required attribute | `{ "key": "voltage", "label": "Voltage", "type": "text" \| "number" \| "choice", "options": [...] }`, `options` only for `choice`. The product's `attributes` holds a value per key. Submitting a product whose category requires a key with no value is a 422 naming the key |
| Admin category routes | `POST /staff/categories`, `PATCH /staff/categories/{id}`, admin only, each audited; `GET /staff/categories` lists every category, turned-off ones included, for the admin screen (a read, not audited). A category is turned off (`active = false`), never deleted, while products use it. A parent cannot be the category itself or one of its descendants |
| Dashboard route | `GET /seller/dashboard?days=30`, any member of the seller organisation, read only. Revenue counts paid orders only, in integer RWF |
| Price in Sprint 4 | One list price per variant, stored as a price rule (minimum quantity 1, no buyer) for each channel the product is visible in. Tier breaks, per-buyer lists and contract prices are FR-PLT-15 and FR-SEL-05, in Sprint 6 |
| Opening stock | Entered with the variant and recorded as a `receive` movement. Other adjustments with a reason are FR-SEL-04, Sprint 6 |
| Review | This sprint stops at `pending_review`. Whether every listing is reviewed or only flagged ones (FR-PLT-19), and the staff review screens, are settled with the moderation hold in Sprint 6 |

## Decided by the product owner, 21 December 2026 (asked by engineering)
- **Sample orders.** The demo world seeds orders and order lines only, with references starting `DEMO-`. They carry no payment and no ledger entries and do not move stock, so the rule that an order is Paid only after the MoMo callback and a status query agree, and that every money movement is a balanced ledger entry, is not imitated before Sprint 8 decides accounts and fees. Checkout (Sprint 7) and payments (Sprint 8) replace them.
- **Revenue.** An order counts as revenue when it was paid and was not cancelled or refunded afterwards; a disputed order counts until it is refunded.

## Consequences
- Migration 17 holds the rules: `catalog.variant_costs`, `catalog.product_images` (a seller may delete its own photos, the third kind of row the API deletes after cart lines and addresses, ADR 0003), the required-attribute shape, the tree rule, `catalog.create_category` and `catalog.update_category` for admins, and the submit rule. The image limit is the setting `catalog.max_images_per_product`.
- Until review is settled, the database still lets a verified seller's own role set a product active (07_rls.sql); the API offers no route that does. Sprint 6 decides who makes a listing live and tightens this.
- Routes are added to `docs/api/additions.json` with this ADR as their decision: `GET /staff/categories`, `POST /staff/categories`, `PATCH /staff/categories/{id}`, `GET /seller/dashboard`, and the image routes.
- Seller product routes (task 3), engineering choices within the confirmed decisions:
  - Only a `draft` or `rejected` product, and its variants, can change; anything else answers 409 `product_conflict`. What a seller may change on a listing in review or live is left to Sprint 6 with review.
  - `POST /seller/products/{id}/submit` writes `product.submitted` to the audit log. Draft edits are not audited: they change nothing anyone else sees.
  - Attribute values are checked against the category: an unknown key, a number that is not a number, or a choice outside the list is a 422 on `attributes.<key>`.
  - A unit cost can be changed but not removed, so the inventory value never silently loses a line.
  - `GET /seller/products/{id}` is added to `docs/api/additions.json`.
- Product photos (task 3b), engineering choices within the confirmed decision:
  - The photo is checked when it is attached, in the request, rather than by the background checker documents use, so the seller sees at once whether it was accepted. A full product is refused before any scan.
  - Photos are served through the API: `GET /catalog/images/{id}` for anyone, answering only while the caller may see the product (the product's row-level security, so a draft or a suspended seller's listing gives 404), kept for 5 minutes by caches; and `GET /seller/products/{id}/images/{imageId}` for the seller's own photos, drafts included, never cached. The bucket stays private, as `infra/` built it. A CDN in front is left to the launch infrastructure.
  - Photos change, like the product, only while it is a draft or rejected. Moving a photo to a place renumbers the others, so the order has no ties.
  - Removing a photo deletes its file in the same request; if the store cannot be reached the request fails and the photo stays.
  - Nothing about photos is audited: they change only the seller's own draft.
  - `PRODUCT_IMAGE_MAX_BYTES` may lower the 5 MB limit, never raise it past what migration 17 accepts.
- Stock (task 4), engineering choices within FR-SEL-02 and DB spec 11.2:
  - `GET /seller/stock` lists every one of the seller's variants, whatever the product's status, since the stock is the seller's either way. Available is on hand less reserved. A variant is flagged low when available is at or under its reorder point, which is how the spec's `stock.low` event reads ("available stock falls to the reorder point"); with a reorder point of 0, that means out of stock.
  - The response carries `seller_owned_stock` (`value`, `counted_variants`, `not_counted_variants`) over all the seller's variants, not one page. A variant with no unit cost has `value: null` and is not counted.
  - "Seller" as a caller means owner, manager, stock_clerk or finance (DB spec section 11). A seller organisation's buyer and accountant (ADR 0007) are refused on seller routes. Task 3 had let them in; corrected in task 4.
- Dashboard (task 5), engineering choices within the decisions:
  - Revenue is the order total in whole RWF, on the Kigali day it was paid. The trend lists every day of the window, empty days at 0. Orders by status counts orders placed in the window, by their status now. The channel mix and the top products (by revenue, top 5, grouped by product) use the orders that count as revenue.
  - The order queue holds what waits on the seller: paid, accepted and packed orders, and credit-term orders still placed (DB spec 5.3 lets them be accepted before payment). Oldest first, 10 shown, with the total. `accept_by` is given while an order still waits to be accepted.
  - Low-stock alerts are the first 10 variants at or under their reorder point, as in `GET /seller/stock`.
  - `days` is 1 to 90, default 30. The Caller label for "any member of the seller organisation" is `Seller organisation: any member`, so the buyer and accountant of a seller organisation see it too.
  - The Reporting module owns the dashboard. It reads orders through the Orders module's `SellerOrdersReader`, and products and stock through the Catalog module's services, never their tables (Architecture 3).
- Business Console screens (task 6), engineering choices within the decisions:
  - The console acts for one seller organisation at a time; a person in several picks one. Every member sees the dashboard; Products and Stock are shown to the four seller roles only, and a buyer or accountant who opens them is told why.
  - The dashboard says its figures come from the sample orders until checkout opens. The revenue trend is drawn as bars with the same figures in a table, so it does not rest on the drawing.
  - The editor lists what still blocks review (no variant, a missing required detail, a channel without a price) from the product the API returns; the API's 422 on submit stays the rule. An unverified seller sees the verification lock and a link to `/get-verified` instead of the send button.
  - A listed or in-review product is shown read-only; stock changes after the opening stock are left to Sprint 6 (FR-SEL-04), and the screens say so.
  - A seller's photos, drafts included, are read with the organisation header through `GET /seller/products/{id}/images/{imageId}` and shown from the browser's memory, not from the public route.
- Tenant isolation (task 7), engineering choices within NFR-SEC-02 and TC-NFR-SEC-02:
  - The suite is one API test over every route that reaches an organisation or another person, not one per module, so a new route cannot be added without a case or a stated reason it reaches no other tenant (`NO_TENANT` in the test). Staff and sign-in routes are left to the route matrix.
  - The database trusts `app.org_id` as the API sets it, after the API has checked the caller's membership (ADR 0003, ADR 0004). A changed `X-Organisation-Id` is therefore tested through the API, where it must answer 403 `forbidden`.
  - An identifier carried in a request body rather than the path, another person's upload key, is answered 422 on `storage_key` with code `not_found`, exactly as a made-up key under someone else's id, so it tells A nothing about B. Whether TC-NFR-SEC-02's "403 or 404" should also cover this answer is open with the product owner.
- The route matrix (TC-PLT-04) and the audit inventory (TC-PLT-45) cover each new route.
- Until Sprint 6 decides review, the demo world's active listings come from the seed, and a seller's new products wait in review.

## Amended for Sprint 5 (product owner, 28 December 2026)
The R1 gate (Test Plan 4.2) asks for a published listing, so Sprint 5 adds staff review ahead of the moderation hold:
- `GET /staff/products` and `POST /staff/products/{id}/decision` (DB spec 11) are built for admins (the spec says "Staff"; the product owner chose admins). An admin lists a product or sends it back with a note the seller sees; an admin never decides a product of an organisation they belong to; each decision is audited. `GET /staff/products/{id}/images/{imageId}` lets the reviewer see photos before they are public (docs/api/additions.json). Screen: `/admin/products`.
- Migration 18 closes the gap noted under Consequences: a seller's own role can no longer create or move a product to active. A product starts as a draft, and only staff review moves it from `pending_review` to `active` or `rejected`, with the reviewer and time recorded.
- Until Sprint 6, every product sent for review waits for an admin. Whether FR-PLT-19 later holds only flagged or prohibited listings, and pausing and reactivating listings, stay with the moderation hold in Sprint 6.
