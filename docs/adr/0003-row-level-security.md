# ADR 0003: Row-level security policies

- Status: Accepted
- Date: 2026-12-07
- Implements: NFR-SEC-02 (second line of defence), Architecture 5.1, DB spec section 1
- Migration: `db/schema/07_rls.sql`

## Context

The DB spec gives one RLS pattern: each tenant table gets a policy matching its owner column to the session setting `app.org_id`. A separate read-only role sees only active public listings. The schema does not fit that pattern everywhere:

- Orders, checkouts and invoices belong to two parties. A B2C shopper has no organisation.
- Child tables (variants, order lines, bid lines and others) have no organisation column, although Architecture 5.1 says every tenant table carries one.
- Staff and background jobs must read across organisations.
- RFQs are read by their enterprise, invited suppliers and the opportunity feed, and bids must stay hidden from other bidders.

The four answers below were chosen by the product team on 2026-12-07.

## Decision

1. **Two parties: org OR user.** A row is visible when an owning organisation equals `app.org_id`, or when its owning user equals `app.user_id`. Personal tables (addresses, carts, notifications, consents, assistant sessions) match on `app.user_id`. The API sets both settings with `SET LOCAL` at the start of every request transaction. `app.user_id` is already read by the order status trigger.
2. **Child tables via their parent.** A child row is visible when its parent row is visible (`EXISTS` on the parent). The published schema gains no columns. Where two policies would reference each other (RFQs and invites), the check goes through a small `SECURITY DEFINER` helper so Postgres does not recurse.
3. **Three database roles.**

   | Role | Used by | Rows |
   |---|---|---|
   | `app_user` | Every signed-in request acting for a user and organisation | Only what the policies allow |
   | `app_public` | Public catalog routes with no session | Active products sold in B2C, their variants, B2C list prices and stock; categories; verified sellers; trust scores; published reviews |
   | `app_service` | The worker, provider webhooks, unauthenticated auth routes (register, OTP, login), and `/staff` routes after the API's staff-role check | Every row, through an explicit `USING (true)` policy on each table rather than `BYPASSRLS`, which managed PostgreSQL may not grant |

   All three are `NOLOGIN` group roles. Each deployment's login role is granted membership and switches with `SET LOCAL ROLE`.
4. **RFQs and bids.** An RFQ is visible to its enterprise, to invited suppliers, and to any seller organisation once its status is open or later. A bid is visible only to the bidding supplier and to the RFQ's enterprise. An award and its purchase order are visible to the enterprise and the winning supplier. The hidden budget ceiling is removed by the API, because RLS works on rows, not columns.

## Rules that follow

- **Command-level policies.** A table gets an `app_user` policy only for the commands that table's routes perform. Anything without a policy is refused. Ledger entries, payouts, invoices, trust events, fee rules, settings and categories are read-only for `app_user`, and written by `app_service`.
- **Definer functions.** Seven schema functions must act on rows outside the caller's tenant, or must see every row they guard. They become `SECURITY DEFINER` with `search_path` pinned:
  - `rfq.guard_bid`: it locks the RFQ with `FOR SHARE`, which under RLS needs an UPDATE policy a supplier does not have. Its minimum-decrement check must also see all of the bidder's earlier bids.
  - `catalog.reserve_stock`, `catalog.release_reservation` and `catalog.commit_reservation`: a buyer's checkout holds a seller's stock.
  - `rfq.extend_if_sniped`: a supplier's bid moves the enterprise's end time. Under plain RLS the update would touch zero rows and anti-sniping would silently stop.
  - `platform.audit_chain`: each new row must read the previous row's hash, which `app_user` cannot see.
  - `payments.assert_balanced` also becomes a definer, so the balance check sums the whole transaction whoever inserts.
- **Views stay with the service.** `rfq.bid_ranking` and `payments.account_balances` run with their owner's rights, so they are granted only to `app_service`. A bidder's rank comes from `/supplier/rfqs/{id}/position`, computed in the API.
- **Write-only tables.** `app_user` may insert into `platform.audit_log` and `platform.outbox` but not read them. Inserts there must not use `RETURNING`.
- **Deletes.** Rows are retired by status (DB spec section 1). Two API routes do delete, so `app_user` may `DELETE` its own rows in exactly two tables: `orders.cart_lines` (`DELETE /cart/lines/{variant_id}`) and `orders.addresses` (`DELETE /me/addresses/{id}`). An address used by a checkout cannot be deleted, because of its foreign key.
- **Owner bypass.** Tables are not set to `FORCE ROW LEVEL SECURITY`. The migration role owns them and must stay out of request paths.

## Consequences

- The API must set `app.org_id`, `app.user_id` and the role on every request transaction. Sprint 1 task 6 builds that middleware.
- The isolation suite (TC-NFR-SEC-02) still runs at the API level. `db/tests/test_rls.cjs` proves the policies themselves.
- Architecture 5.1 ("every tenant-owned table carries an organisation ID") and the DB spec's single-pattern description should be updated to point here.
