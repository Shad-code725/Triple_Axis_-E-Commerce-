// Lists the findings of the ZAP reports by risk and fails on a High one (Sprint 5 task 7; TC-NFR-SEC-04).
// Usage: node tooling/zap/summary.mjs <report.json>... Writes the table to $GITHUB_STEP_SUMMARY when set.
import { appendFileSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

const RISK = ['Informational', 'Low', 'Medium', 'High'];
const rows = [];
for (const file of process.argv.slice(2)) {
  const report = JSON.parse(readFileSync(file, 'utf8'));
  for (const site of report.site ?? []) {
    for (const alert of site.alerts ?? []) {
      rows.push({
        scan: basename(file, '.json'),
        risk: Number(alert.riskcode),
        rule: alert.pluginid,
        name: alert.name,
        count: alert.instances?.length ?? Number(alert.count ?? 0),
        example: alert.instances?.[0]?.uri ?? '',
      });
    }
  }
}
rows.sort((a, b) => b.risk - a.risk || a.scan.localeCompare(b.scan) || Number(a.rule) - Number(b.rule));

const high = rows.filter((r) => r.risk >= 3);
const lines = ['### Dynamic scan (OWASP ZAP, passive)', ''];
if (rows.length === 0) lines.push('No findings.');
else {
  lines.push('| Scan | Risk | Rule | Finding | Instances | Example |', '|---|---|---|---|---|---|');
  for (const r of rows) lines.push(`| ${r.scan} | ${RISK[r.risk] ?? r.risk} | ${r.rule} | ${r.name} | ${r.count} | ${r.example} |`);
}
lines.push('', high.length > 0 ? `**${high.length} High finding(s): the build fails.**` : 'No High finding.');
const text = lines.join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
process.exit(high.length > 0 ? 1 : 0);
