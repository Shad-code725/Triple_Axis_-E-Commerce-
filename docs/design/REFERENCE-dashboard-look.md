# Design reference: dashboard look and motion

A reference the product owner shared on 23 December 2026 (a 10-second screen recording of a third-party
retail dashboard concept). **It is a reference for layout, look and behaviour only.** Nothing in it is to be
copied: not its name or logo, its wording, its data, its people, its icons or its features. Our screens keep
our own content, our requirements (SRS) and our approved design foundation (Sprint 3, design tokens in
`apps/web/app/globals.css`); where this reference and a requirement disagree, the requirement wins and the
point goes to the product owner.

Status: **noted, not planned.** How and when we use it is to be agreed with the product owner and placed in
the UI design phase.

## What the reference shows

### Layout (the frame every screen shares)
- **A fixed left sidebar** (about 200 px at desktop width):
  - the product mark at the top;
  - a **context switcher card** under it (an avatar tile, a name, a one-line subtitle, an up/down chevron);
  - **navigation in small labelled groups**, each with a tiny all-caps group label, an icon per item, and a
    **count badge** (a small dark pill) on items that need attention;
  - the **current item is a white raised pill** on the light grey sidebar;
  - at the bottom: a settings item, a muted status card (two lines), and the **signed-in person** (avatar,
    name, role, a "more" button).
- **A slim top bar** across the content area: a wide **search field with a keyboard shortcut hint** on the
  left; on the right a scope picker (a green dot and a name in a pill), a stack of team avatars with "+N", a
  notifications bell with a dot, and **one dark primary button**.
- **A page header**: a large title, a muted one-line summary under it; actions on the right (a segmented
  period switch, a light "Export" button, a dark primary action).
- **Content on cards**: white cards with large radius (about 16 px), no visible borders, very soft shadow,
  on a warm light-grey page. Generous padding; 12 to 16 px gaps.

### Screen patterns
- **Dashboard**: a row of **four KPI tiles** (label with an info icon, a small coloured icon tile at the
  top right, a big number, a change line under it); a wide **trend card** (title, headline figure with a
  change chip, a filter button; thin bars with a smoothed line over them and a hover tooltip showing value,
  change and time); a **highlight card** with a soft gradient (one insight in large text); a **"needs
  attention" list** with a count chip; a **recent items table** with sort and filter buttons; a **top items
  list** with thumbnails, a figure and a thin progress bar under each.
- **List screen (orders)**: **tabs with counts** under the title; a filter row (search field plus filter
  pills such as "Store: All", "Today", and "Showing 9 of N" at the right); a table with avatar plus two-line
  cells and **soft status pills** (pale tint, coloured text); **selecting a row opens a detail panel on the
  right** without leaving the list: identifiers, status pills, a **vertical timeline** of steps with times,
  the items with thumbnails and prices, totals, the people involved, and two actions pinned at the bottom.
- **Catalogue screen (products)**: thumbnail plus name with a muted second line (variants, SKU); category;
  price; **a small grid of coloured stock cells per location** (green healthy, orange low, red out, with a
  legend at the top right); total; a status pill that can say *where* the problem is ("Low in 2"); paging
  with "1–9 of N" and Previous / Next.
- **Reports**: KPI tiles; a trend card with a **segmented switch** (three measures); a **share list**
  (name, value and percent, a thin bar each); a **report library table** (name, schedule, status, download).

### Motion (from the code shown in the recording)
- **Navigation pill slides** to the new item: its leading edge moves first (about 0.36 s), the trailing
  edge catches up (about 0.55 s).
- **The current page leaves** quickly: fade out, blur about 10 px, move up about 12 px, 0.3 s.
- **The new page's cards arrive** one after another: from transparent, blurred about 12 px and 24 px lower,
  staggered about 0.045 s apart, easing out, starting about 0.28 s in.
- **Big numbers count up** to their value (about 0.95 s, easing out).
- Hover states: rows lift to a pale highlight; chart tooltips follow the pointer.

## Points to settle before it is used (for the planning conversation)
1. **Our design foundation**: the Sprint 3 tokens and components were approved by the product owner. This
   look changes them (warmer grey page, borderless cards, dark primary buttons, a sidebar shell). Adopt it
   as a restyle of the foundation, or only for the Business Console and admin?
2. **FR-INT-02**: the console "shall use a restrained palette so that status colours are the only strong
   accents". The reference uses purple for charts and coloured icon tiles. Keep the chart and tiles in our
   neutral or brand colour, or change the requirement through a change request.
3. **FR-INT-01 (360 px)**: the reference is desktop only. At phone width the sidebar becomes a drawer, the
   detail panel a full screen, wide tables become cards (as `RecordList` does now), the stock grid needs its
   own phone layout.
4. **Motion and accessibility**: honour `prefers-reduced-motion` (no blur, no slide, numbers shown at once);
   count-up numbers must not be read aloud while they move. The recording uses GSAP; a new dependency needs
   a decision (CSS transitions or a small React library are alternatives).
5. **Features in the reference that our documents do not have** (left out unless the SRS gets them): a point
   of sale terminal, quotations, store transfers and riders, "vs last Thursday" comparisons, scheduled and
   emailed reports, an AI-like insight card, team avatars in the top bar. Where a slot in the layout suits
   one of our own requirements (for example the attention list for our order queue and low-stock alerts, the
   stock grid for stock per variant), we use the slot with our content.
6. **Which screens first**: the console (dashboard, products, stock) and the admin back office are the
   closest fit; shopper and business-buyer screens follow their own channel vocabulary (FR-INT-03).
