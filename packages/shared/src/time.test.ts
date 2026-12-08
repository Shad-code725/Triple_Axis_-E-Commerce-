import { describe, expect, it } from 'vitest';
import { kigaliParts, parseUtcIso, toUtcIso } from './time.js';

// TC-DAT-03: stored in UTC; a screen shows 14:00 Kigali time for 12:00 UTC.
describe('time (FR-DAT-03)', () => {
  it('shows 12:00 UTC as 14:00 in Kigali', () => {
    const p = kigaliParts(parseUtcIso('2026-12-07T12:00:00Z'));
    expect([p.hour, p.minute]).toEqual([14, 0]);
  });

  it('rolls the Kigali date forward late in the UTC day', () => {
    const p = kigaliParts(parseUtcIso('2026-12-31T23:30:00Z'));
    expect([p.year, p.month, p.day, p.hour]).toEqual([2027, 1, 1, 1]);
  });

  it('round-trips ISO strings with a trailing Z and refuses offsets', () => {
    expect(toUtcIso(parseUtcIso('2026-12-07T12:00:00.000Z'))).toBe('2026-12-07T12:00:00.000Z');
    expect(() => parseUtcIso('2026-12-07T14:00:00+02:00')).toThrow(RangeError);
  });
});
