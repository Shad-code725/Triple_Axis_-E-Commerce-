// The R1 demo world (Test Plan 3.2; SRS 10.2: Kigali locations and RWF amounts). Everything here is
// synthetic: people are invented, email addresses use the reserved example.test domain, and no phone
// numbers are stored, so no sandbox SMS can reach a real person (Test Plan 3.1, NFR-CMP-04).

export const POLICY_VERSION = 'seed-2026-12';

// [key, full name, locale]
export const PEOPLE = [
  ['shopper', 'Aline Uwimana', 'rw'],
  ['cafe_owner', 'Jean Bosco Habimana', 'rw'],
  ['cafe_buyer', 'Claudine Mukamana', 'en'],
  ['cafe_accountant', 'Eric Niyonzima', 'fr'],
  ['ikaze_owner', 'Diane Ingabire', 'en'],
  ['ikaze_manager', 'Patrick Nshimiyimana', 'rw'],
  ['ikaze_clerk', 'Grace Umutoni', 'rw'],
  ['ikaze_finance', 'Emmanuel Tuyishime', 'en'],
  ['hotel_requester', 'Solange Uwase', 'fr'],
  ['hotel_approver', 'Olivier Mugisha', 'en'],
  ['hotel_procurement', 'Josiane Iradukunda', 'en'],
  ['hotel_finance', 'Fabrice Ndayisaba', 'fr'],
  ['supplier', 'Vestine Nyiraneza', 'rw'],
  ['officer', 'Innocent Hakizimana', 'en'],
  ['support', 'Chantal Mukeshimana', 'rw'],
  ['admin', 'Thierry Bizimana', 'en'],
  ['isoko_owner', 'Gilbert Kamanzi', 'rw'],
  ['umucyo_owner', 'Esperance Mukandayisenga', 'en'],
  ['gikondo_owner', 'Samuel Rukundo', 'en'],
  ['textiles_owner', 'Annet Uwamahoro', 'rw'],
  ['kanombe_owner', 'Jean Paul Murenzi', 'fr'],
  ['muhima_owner', 'Sandrine Umuhoza', 'en'],
  ['academy_owner', 'Pacifique Ishimwe', 'en'],
  ['health_owner', 'Yvonne Kayitesi', 'fr'],
  ['logistics_owner', 'Joseph Nkurunziza', 'rw'],
  ['events_owner', 'Clarisse Mutesi', 'en'],
];

// Staff roles in identity.staff_roles. The Test Plan also lists finance staff, but the schema has no
// such role yet; it is an open question for bank-transfer matching (R3).
export const STAFF = [
  ['officer', 'verification_officer'],
  ['support', 'support_agent'],
  ['admin', 'admin'],
];

// Verification history, relative to the seed run:
//   verified:  approved `ageDays` ago
//   pending:   submitted a few hours ago, inside the 24-hour service level
//   rejected:  decided with a written reason
//   suspended: approved, later suspended by an admin
// Levels follow ADR 0008: full for sellers and enterprises, basic for business buyers.
//   unverified: never submitted
// trust: 'recent' or 'decayed' (events about two years old, so the score has faded).
export const ORGANISATIONS = [
  // Sellers
  { key: 'ikaze', kind: 'business', seller: 'growth', legal: 'Ikaze Hardware Ltd', trade: 'Ikaze Hardware', district: 'Nyarugenge', sector: 'Nyarugenge', status: 'verified', level: 'full', ageDays: 120, trust: 'recent',
    members: [['ikaze_owner', 'owner'], ['ikaze_manager', 'manager'], ['ikaze_clerk', 'stock_clerk'], ['ikaze_finance', 'finance']] },
  { key: 'isoko', kind: 'business', seller: 'starter', legal: 'Isoko Fresh Foods Ltd', trade: 'Isoko Fresh', district: 'Gasabo', sector: 'Kimironko', status: 'verified', level: 'full', ageDays: 45, trust: 'recent',
    members: [['isoko_owner', 'owner']] },
  { key: 'umucyo', kind: 'business', seller: 'pro', legal: 'Umucyo Electronics Ltd', trade: 'Umucyo Electronics', district: 'Gasabo', sector: 'Remera', status: 'verified', level: 'full', ageDays: 760, trust: 'decayed',
    members: [['umucyo_owner', 'owner']] },
  { key: 'kacyiru', kind: 'business', seller: 'growth', legal: 'Kacyiru Catering Supplies Ltd', trade: 'Kacyiru Catering', district: 'Gasabo', sector: 'Kacyiru', status: 'verified', level: 'full', ageDays: 200, trust: 'recent',
    members: [['supplier', 'owner']] },
  { key: 'gikondo', kind: 'business', seller: 'starter', legal: 'Gikondo Office Supplies Ltd', trade: 'Gikondo Office', district: 'Kicukiro', sector: 'Gikondo', status: 'pending', level: 'full',
    members: [['gikondo_owner', 'owner']] },
  { key: 'textiles', kind: 'business', seller: 'starter', legal: 'Nyamirambo Textiles Ltd', trade: 'Nyamirambo Textiles', district: 'Nyarugenge', sector: 'Nyamirambo', status: 'unverified',
    members: [['textiles_owner', 'owner']] },
  { key: 'kanombe', kind: 'business', seller: 'starter', legal: 'Kanombe Building Materials Ltd', trade: 'Kanombe Building', district: 'Kicukiro', sector: 'Kanombe', status: 'rejected', level: 'full',
    reason: 'The TIN on the application does not match the registration certificate.',
    members: [['kanombe_owner', 'owner']] },
  { key: 'muhima', kind: 'business', seller: 'starter', legal: 'Muhima Beauty Ltd', trade: 'Muhima Beauty', district: 'Nyarugenge', sector: 'Muhima', status: 'suspended', level: 'full', ageDays: 400, trust: 'recent',
    reason: 'Repeated listings of products without the required authorisation.',
    members: [['muhima_owner', 'owner']] },
  // Business buyer
  { key: 'cafe', kind: 'business', legal: 'Kimihurura Cafe Ltd', trade: 'Kimihurura Cafe', district: 'Gasabo', sector: 'Kimihurura', status: 'verified', level: 'basic', ageDays: 60, trust: 'recent',
    members: [['cafe_owner', 'owner'], ['cafe_buyer', 'buyer'], ['cafe_accountant', 'accountant']] },
  // Enterprises
  { key: 'hotel', kind: 'enterprise', legal: 'Imena Hotel Ltd', trade: 'Imena Hotel', district: 'Gasabo', sector: 'Kimihurura', status: 'verified', level: 'full', ageDays: 90, trust: 'recent',
    members: [['hotel_requester', 'requester'], ['hotel_approver', 'approver'], ['hotel_procurement', 'procurement_officer'], ['hotel_finance', 'finance_viewer']] },
  { key: 'academy', kind: 'enterprise', legal: 'Inzozi Academy Ltd', trade: 'Inzozi Academy', district: 'Kicukiro', sector: 'Niboye', status: 'pending', level: 'full',
    members: [['academy_owner', 'procurement_officer']] },
  { key: 'health', kind: 'enterprise', legal: 'Ubuntu Health Initiative', trade: 'Ubuntu Health', district: 'Nyarugenge', sector: 'Kimisagara', status: 'unverified',
    members: [['health_owner', 'procurement_officer']] },
  { key: 'logistics', kind: 'enterprise', legal: 'Gatsata Logistics Ltd', trade: 'Gatsata Logistics', district: 'Gasabo', sector: 'Gatsata', status: 'rejected', level: 'full',
    reason: 'The authorisation letter is not signed by a director named on the registration certificate.',
    members: [['logistics_owner', 'procurement_officer']] },
  { key: 'events', kind: 'enterprise', legal: 'Kinyinya Events Ltd', trade: 'Kinyinya Events', district: 'Gasabo', sector: 'Kinyinya', status: 'suspended', level: 'full', ageDays: 300, trust: 'recent',
    reason: 'Three purchase orders issued and then left unpaid.',
    members: [['events_owner', 'procurement_officer']] },
];

// Enterprise that holds B2E contract prices with the supplier.
export const CONTRACT = { supplier: 'kacyiru', buyer: 'hotel', discountBp: 1500, days: 365 };

// 20 categories, 10 products each. Base prices are typical Kigali shelf prices in RWF for one unit.
// [slug, name, seller, unit, base price, [products]]
export const CATEGORIES = [
  ['hand-tools', 'Hand tools', 'ikaze', 'piece', 6500,
    ['Claw hammer 450 g', 'Steel tape measure 5 m', 'Flat screwdriver set', 'Combination pliers 200 mm', 'Hacksaw with blade', 'Adjustable spanner 250 mm', 'Spirit level 600 mm', 'Wood chisel set', 'Utility knife', 'Masonry trowel']],
  ['power-tools', 'Power tools', 'ikaze', 'piece', 68000,
    ['Cordless drill 18 V', 'Angle grinder 115 mm', 'Jigsaw 650 W', 'Rotary hammer drill', 'Electric planer', 'Circular saw 185 mm', 'Orbital sander', 'Heat gun 2000 W', 'Bench grinder', 'Impact driver 18 V']],
  ['plumbing', 'Plumbing', 'ikaze', 'piece', 4500,
    ['PVC pipe 1/2 inch 3 m', 'Brass tap 1/2 inch', 'Ball valve 3/4 inch', 'Toilet cistern set', 'Kitchen sink mixer', 'PPR elbow 25 mm pack', 'Thread seal tape', 'Flexible hose 40 cm', 'Water tank float valve', 'Floor drain 100 mm']],
  ['electrical', 'Electrical supplies', 'ikaze', 'piece', 3500,
    ['Twin and earth cable 2.5 mm 10 m', 'Double socket outlet', 'One-gang light switch', 'LED bulb 9 W', 'Circuit breaker 16 A', 'Extension lead 4-way', 'Insulating tape', 'Junction box', 'LED tube 18 W', 'Cable ties 100 pack']],
  ['paint', 'Paint', 'ikaze', 'litre', 7000,
    ['Emulsion paint white 4 L', 'Gloss enamel black 1 L', 'Wall primer 4 L', 'Roof paint red oxide 4 L', 'Wood varnish clear 1 L', 'Paint roller 9 inch', 'Paint brush set', 'Masking tape 48 mm', 'Wall filler 1 kg', 'Thinner 1 L']],
  ['rice-grains', 'Rice and grains', 'isoko', 'kg', 1600,
    ['Long grain rice 25 kg', 'Basmati rice 5 kg', 'Maize flour 10 kg', 'Sorghum flour 2 kg', 'Red beans 5 kg', 'Green peas 1 kg', 'Cassava flour 5 kg', 'Wheat flour 2 kg', 'Soya beans 2 kg', 'Groundnuts 1 kg']],
  ['cooking-oil', 'Cooking oil', 'isoko', 'litre', 3800,
    ['Sunflower oil 5 L', 'Vegetable oil 20 L', 'Palm oil 3 L', 'Soya oil 1 L', 'Sunflower oil 1 L', 'Vegetable oil 3 L', 'Olive oil 500 ml', 'Avocado oil 250 ml', 'Groundnut oil 2 L', 'Ghee 500 g']],
  ['beverages', 'Beverages', 'isoko', 'piece', 1200,
    ['Rwandan coffee beans 500 g', 'Black tea 250 g', 'Mineral water 1.5 L', 'Passion fruit juice 1 L', 'Pineapple juice 1 L', 'Ground coffee 250 g', 'Green tea 100 g', 'Sparkling water 500 ml', 'Hibiscus tea 100 g', 'Mango juice 1 L']],
  ['fresh-produce', 'Fresh produce', 'isoko', 'kg', 900,
    ['Irish potatoes 10 kg', 'Tomatoes 5 kg', 'Onions 5 kg', 'Green bananas bunch', 'Avocados 2 kg', 'Carrots 2 kg', 'Cabbage', 'Pineapples 3 pack', 'Passion fruit 1 kg', 'Sweet potatoes 5 kg']],
  ['dairy', 'Dairy', 'isoko', 'piece', 1100,
    ['Fresh milk 1 L', 'Yoghurt 500 ml', 'Butter 250 g', 'Cheddar cheese 400 g', 'Fermented milk 1 L', 'Cream 250 ml', 'Eggs tray 30', 'Long-life milk 1 L', 'Mozzarella 200 g', 'Ice cream 1 L']],
  ['phones', 'Phones and accessories', 'umucyo', 'piece', 15000,
    ['Smartphone 64 GB', 'Feature phone dual SIM', 'Phone charger 20 W', 'USB-C cable 1 m', 'Power bank 10000 mAh', 'Bluetooth earphones', 'Phone case', 'Screen protector', 'Smartphone 128 GB', 'Car charger']],
  ['computers', 'Computers', 'umucyo', 'piece', 95000,
    ['Laptop 14 inch 8 GB', 'Desktop monitor 22 inch', 'Wireless mouse', 'USB keyboard', 'External hard drive 1 TB', 'USB flash drive 64 GB', 'Wi-Fi router', 'Laptop bag', 'Webcam 1080p', 'Inkjet printer']],
  ['solar-power', 'Solar and power', 'umucyo', 'piece', 45000,
    ['Solar panel 100 W', 'Solar lantern', 'Charge controller 20 A', 'Deep cycle battery 100 Ah', 'Inverter 1000 W', 'Solar home kit', 'Voltage stabiliser', 'UPS 650 VA', 'Solar street light', 'Surge protector']],
  ['kitchen-equipment', 'Kitchen equipment', 'kacyiru', 'piece', 25000,
    ['Stock pot 50 L', 'Chef knife 25 cm', 'Gas burner two-plate', 'Stainless steel tray', 'Commercial blender', 'Chopping board set', 'Serving ladle', 'Frying pan 32 cm', 'Rice cooker 10 L', 'Food warmer']],
  ['cleaning', 'Cleaning supplies', 'kacyiru', 'piece', 3500,
    ['Liquid soap 5 L', 'Floor cleaner 5 L', 'Bleach 5 L', 'Mop with bucket', 'Hand sanitiser 1 L', 'Dishwashing liquid 5 L', 'Microfibre cloths 10 pack', 'Toilet cleaner 1 L', 'Broom', 'Rubber gloves pair']],
  ['disposables', 'Disposables', 'kacyiru', 'pack', 4000,
    ['Paper napkins 500 pack', 'Paper cups 50 pack', 'Food containers 50 pack', 'Wooden cutlery 100 pack', 'Paper bags 100 pack', 'Cling film 300 m', 'Aluminium foil 100 m', 'Drinking straws paper 200 pack', 'Takeaway boxes 50 pack', 'Kitchen towels 6 rolls']],
  ['stationery', 'Stationery', 'gikondo', 'piece', 2500,
    ['A4 paper ream', 'Ballpoint pens 50 pack', 'Exercise books 10 pack', 'Box files 5 pack', 'Stapler', 'Whiteboard markers 4 pack', 'Calculator', 'Envelopes A4 50 pack', 'Sticky notes', 'Desk organiser']],
  ['fabrics', 'Fabrics', 'textiles', 'metre', 4000,
    ['Kitenge print cotton 6 yards', 'Imigongo pattern fabric', 'Cotton bedsheet set', 'Agaseke-weave table runner', 'Linen fabric per metre', 'School uniform fabric', 'Curtain fabric per metre', 'Wax print 6 yards', 'Polyester lining', 'Towel set']],
  ['cement-blocks', 'Cement and blocks', 'kanombe', 'bag', 11500,
    ['Portland cement 50 kg', 'Concrete blocks 20 pack', 'River sand per tonne', 'Ballast per tonne', 'Iron bar 12 mm', 'Binding wire 1 kg', 'Roofing sheet 3 m', 'Ridge cap', 'Tile adhesive 20 kg', 'Floor tiles per square metre']],
  ['cosmetics', 'Cosmetics', 'muhima', 'piece', 3000,
    ['Shea butter lotion 400 ml', 'Hair oil 200 ml', 'Body soap 3 pack', 'Petroleum jelly 250 ml', 'Toothpaste 150 g', 'Deodorant 150 ml', 'Hair braids pack', 'Face cream 50 ml', 'Shampoo 400 ml', 'Lip balm']],
];
