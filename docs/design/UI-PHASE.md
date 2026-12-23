# UI phase: the dashboard look (proposed)

Status: **direction agreed, details later.** Drafted 23 December 2026; the product owner's answers of the
same day are recorded below. The exact sprint and its tasks are settled when we reach the phase. Nothing
here is built before then.

Reference: `docs/design/REFERENCE-dashboard-look.md` (layout, look and motion only; nothing copied).
Requirements: FR-INT-01 (360 px, 44 px targets, no sideways scroll), FR-INT-02 (restrained console palette,
status colours the only strong accents; light and dark themes are R2, Should), FR-INT-03 (each channel's own
navigation and vocabulary, R2), NFR-USE-01 (90% unaided, tested at the R2 gate).
Tests: TC-INT-01, the axe WCAG 2.1 AA scans, and the e2e suites of every screen restyled.

## Decided by the product owner, 23 December 2026
1. **Its own sprint.** The UI phase gets a dedicated sprint. Which one, and what moves to make room, is
   decided when we reach it, through a change request (Project Plan section 3).
2. **Our own design, not a copy.** The reference is an inventory application with its own sections. We take
   its layout, feel and motion, and build our navigation and screens from what Mercado Atlas does (below).
3. **Console and admin first**, then the account pages, then the public and sign-in screens.
4. **Our own colour palette** (FR-INT-02 as written): status colours remain the only strong accents.
5. **Our own motion**, with the transitions listed below; the product owner asked for engineering's view on
   them first (given below, to be confirmed).

## Our navigation, from our requirements (not the reference's)
Each section appears only once it is built and only for the roles that may open it.
- **Business Console** (sellers):
  - Overview: Dashboard (FR-SEL-01), the Business Assistant later (FR-SEL-10, R3).
  - Sell: Orders, one queue with accept, reject, pack, ship and deadlines (FR-SEL-03, R2); Tenders to bid
    on (B2E, R3).
  - Catalogue: Products (FR-PLT-14), Stock with adjustments and history (FR-SEL-02, FR-SEL-04), Prices,
    tiers and buyer lists (FR-SEL-05).
  - Money: Balance and payouts (FR-SEL-06), Exports (FR-SEL-08).
  - Your business: Team (FR-SEL-07), Trust score (FR-SEL-09), Verification (FR-PLT-07).
- **Admin back office** (staff): Verification queue, Suspension, Categories, Audit log today; moderation
  (FR-PLT-19) and the R2 and R3 staff screens join as they are built.

## Tasks (in order; each closes with its tests)
1. **Proposal for approval.** A clickable mock on the `/design` page: the sidebar shell and the console
   dashboard with our own content, at 1280 and 360 px, motion on and off. Approved before anything else is
   built, as the Sprint 3 foundation was.
2. **Tokens.** Update the theme in `apps/web/app/globals.css`: warm light-grey page, borderless cards with
   large radius and a soft shadow, a dark primary button, sidebar surfaces. Status colours stay the only
   strong accents (FR-INT-02); every text and control pair checked to WCAG AA contrast.
3. **Components** in `apps/web/components/ui`: sidebar navigation (groups, count badges, the current-item
   pill), the organisation switcher card (our existing seller choice), top bar, KPI tile, trend card with
   tooltip and its table view, list toolbar (tabs with counts, filter pills, "showing n of N"), soft status
   pill, detail side panel (a full screen at 360 px), timeline. The `/design` page shows each one.
4. **Shells.** The Business Console and the admin back office move to the sidebar shell; at 360 px the
   sidebar is a drawer behind a menu button. Navigation shows only what the caller's role may open, as now.
5. **Screens.** Console dashboard, products, product editor and stock; admin verification, suspension,
   audit and categories; then the account pages; then, if decision 2 says so, the public and sign-in
   screens. Each keeps its content and behaviour; only the look and layout change.
6. **Motion.** The sliding current-item pill, the page leaving and cards arriving, numbers counting up.
   With `prefers-reduced-motion` there is none of it and numbers show at once; screen readers read the
   final number only.
7. **Tests.** TC-INT-01 over every restyled screen, axe at 1280 and 360 px, a reduced-motion run, and the
   existing e2e suites updated to the new layout (no behaviour change, so no test loses an assertion).

Left out, because our documents do not have them: a till or point of sale, quotations, transfers between
stores, riders, comparisons such as "vs last Thursday", scheduled or emailed reports, an insight card, team
avatars and a global search box (search is FR-PLT-17, Sprint 6; the top bar gets it then). A stock grid
per location waits for locations, which the documents do not define; our stock stays per variant.

## Transitions requested by the product owner (engineering's view, to be confirmed)
All built in CSS (and a little React), animating only transform and opacity so they stay smooth on
low-end Android phones; 150 to 300 ms; none delays input; with `prefers-reduced-motion` each becomes an
instant change.

| Transition | Where we would use it | View |
|---|---|---|
| Tab pill glide | console and admin navigation, status tabs, the period switch, segmented controls | Yes: the core of the look; it shows where you are |
| Skeleton handoff | every screen that loads data (dashboard cards, tables, the editor) | Yes: replaces "Loading…" text, keeps the layout still on slow networks; `aria-busy` while loading |
| Button to progress | long actions: send for review, photo and document upload, later payment | Yes, with honest progress only: real bytes for uploads, an indeterminate state otherwise. A payment never shows "done" before the callback and status check agree |
| Origin-aware pop-ups and menus | organisation switcher, row actions, filter pills, the account menu | Yes: menus grow from the control that opened them |
| Toggle squash | switches (privacy choices, "only low stock", a variant on sale) | Yes: small and clear |
| Search expands | the top-bar search once search exists (FR-PLT-17, Sprint 6); at 360 px an icon that opens full width | Yes, when search is built |
| Magnetic button | one or two main calls to action on the landing page, desktop pointer only | Limited: never in console forms or tables, where a moving target costs precision; no effect on touch |
| Velocity tilt | at most the shopper's product cards or the landing page | Doubtful: decorative, can cause motion discomfort, distracts in data screens. Suggest leaving it out of console and admin, or out entirely |

## Still open
- The sprint the phase occupies and what moves for it (change request).
- Confirmation of the transition table above, especially magnetic button and velocity tilt.
