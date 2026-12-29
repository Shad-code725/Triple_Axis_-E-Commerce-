// Coverage by domain module (NFR-MNT-01, TC-NFR-MNT-01; Sprint 5 task 4). Reads Vitest's
// coverage/coverage-summary.json in the current package, adds the files up per module, prints a table (also
// to the GitHub job summary) and fails when a domain module is under its threshold.
//
// Modules are the Architecture's (section 3), with the folders that belong to each. Shared plumbing is
// reported but not held to a threshold, as it is not a domain module. A module that is not built yet has
// no files and is listed as such; payments and ledger get 90% when they are built (Sprint 8).
//
// Gated: lines, statements and functions. Branches are reported, not gated: the SRS does not name the
// measure, and a defensive fallback that cannot happen (such as `?? 0` after count(*)) counts as an
// uncovered branch.
import { appendFileSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const PACKAGES = {
  api: {
    root: 'src',
    modules: [
      { name: 'Identity and trust', folders: ['auth', 'mfa', 'me', 'organisations', 'documents', 'verification', 'suspension', 'sessions'], min: 70 },
      { name: 'Catalog and stock', folders: ['catalog'], min: 70 },
      { name: 'Orders', folders: ['orders'], min: 70 },
      { name: 'Payments and ledger', folders: ['payments', 'ledger'], min: 90 },
      { name: 'RFQ and auction', folders: ['rfq'], min: 70 },
      { name: 'Notifications', folders: ['messages', 'notifications'], min: 70 },
      { name: 'AI gateway', folders: ['assistant'], min: 70 },
      { name: 'Admin and audit', folders: ['audit'], min: 70 },
      { name: 'Reporting', folders: ['reporting'], min: 70 },
      { name: 'Shared plumbing (not a domain module)', folders: ['common', 'db', 'redis', 'rate-limit', 'health', 'openapi', '.'], min: null },
    ],
  },
  shared: {
    root: 'src',
    modules: [{ name: 'Shared package (not a domain module)', folders: ['.'], min: null }],
  },
};
const GATED = ['lines', 'statements', 'functions'];
const MEASURES = ['lines', 'statements', 'functions', 'branches'];

const pkg = PACKAGES[process.argv[2]];
if (pkg === undefined) throw new Error(`usage: by-module.mjs ${Object.keys(PACKAGES).join('|')}`);
const summary = JSON.parse(readFileSync('coverage/coverage-summary.json', 'utf8'));
const root = resolve(pkg.root);

const totals = new Map(pkg.modules.map((m) => [m.name, Object.fromEntries(MEASURES.map((k) => [k, { total: 0, covered: 0 }]))]));
const unassigned = [];
for (const [file, entry] of Object.entries(summary)) {
  if (file === 'total') continue;
  const rel = relative(root, file);
  const folder = rel.includes('/') ? rel.split('/')[0] : '.';
  const module = pkg.modules.find((m) => m.folders.includes(folder));
  if (module === undefined) {
    unassigned.push(rel);
    continue;
  }
  const t = totals.get(module.name);
  for (const k of MEASURES) {
    t[k].total += entry[k].total;
    t[k].covered += entry[k].covered;
  }
}

const pct = (m) => (m.total === 0 ? null : (100 * m.covered) / m.total);
const show = (v) => (v === null ? '–' : `${v.toFixed(1)}%`);
const lines = [`### Coverage by module: ${process.argv[2]}`, '', '| Module | Lines | Statements | Functions | Branches | Threshold | Result |', '|---|---|---|---|---|---|---|'];
const failures = [];
for (const m of pkg.modules) {
  const t = totals.get(m.name);
  const built = t.lines.total > 0;
  let result = 'reported';
  if (!built) result = 'not built yet';
  else if (m.min !== null) {
    const low = GATED.filter((k) => pct(t[k]) < m.min);
    result = low.length === 0 ? 'pass' : `FAIL (${low.join(', ')})`;
    if (low.length > 0) failures.push(`${m.name}: ${low.map((k) => `${k} ${show(pct(t[k]))}`).join(', ')} under ${m.min}%`);
  }
  lines.push(`| ${m.name} | ${MEASURES.map((k) => show(pct(t[k]))).join(' | ')} | ${m.min === null ? '–' : `${m.min}%`} | ${result} |`);
}
if (unassigned.length > 0) failures.push(`files in no module (add their folder to tooling/coverage-report/by-module.mjs): ${unassigned.join(', ')}`);
lines.push('', 'Gated: lines, statements and functions. Branches are reported.');

const text = lines.join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`);
if (failures.length > 0) {
  console.error(`\nCoverage below threshold (NFR-MNT-01):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
