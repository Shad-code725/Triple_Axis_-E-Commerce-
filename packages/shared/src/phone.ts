// Rwandan mobile numbers (FR-PLT-01, ADR 0007): +250 then 7 and eight more digits, on the MTN (78, 79) and
// Airtel (72, 73) ranges. People type them in several ways; all of these normalise to +250788123456:
// 0788123456, 788123456, 250788123456, +250 788 123 456, +250-788-123-456.
const MOBILE_PREFIXES = ['72', '73', '78', '79'] as const;

export function normaliseRwandanMobile(input: string): string | null {
  const compact = input.trim().replace(/[\s\-().]/g, '');
  const match = /^(?:\+?250|0)?(7\d{8})$/.exec(compact);
  if (match === null) return null;
  const national = match[1] as string;
  if (!MOBILE_PREFIXES.some((p) => national.startsWith(p))) return null;
  return `+250${national}`;
}

export function isRwandanMobile(e164: string): boolean {
  return normaliseRwandanMobile(e164) === e164;
}
