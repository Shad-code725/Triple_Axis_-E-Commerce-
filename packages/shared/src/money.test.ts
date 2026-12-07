import { describe, expect, it } from 'vitest';
import { add, compare, money, MoneyError, subtract, sum } from './money.js';

// TC-DAT-01: integer amount with a currency code; a fractional amount is refused; lines sum to the total.
describe('money (FR-DAT-01)', () => {
  it('defaults to RWF and keeps whole francs', () => {
    expect(money(4500)).toEqual({ amount: 4500, currency: 'RWF' });
  });

  it('refuses fractional, unsafe and non-finite amounts', () => {
    expect(() => money(10.5)).toThrow(MoneyError);
    expect(() => money(Number.MAX_SAFE_INTEGER + 1)).toThrow(MoneyError);
    expect(() => money(Number.NaN)).toThrow(MoneyError);
  });

  it('refuses a malformed currency code', () => {
    expect(() => money(1, 'rwf')).toThrow(MoneyError);
    expect(() => money(1, 'RW')).toThrow(MoneyError);
  });

  it('sums line amounts to the order total', () => {
    const lines = [money(9000), money(1000), money(800)];
    expect(sum(lines)).toEqual(money(10800));
  });

  it('adds, subtracts and compares within one currency only', () => {
    expect(add(money(10000), money(-800))).toEqual(money(9200));
    expect(subtract(money(10000), money(800))).toEqual(money(9200));
    expect(compare(money(1), money(2))).toBe(-1);
    expect(() => add(money(1), money(1, 'USD'))).toThrow(MoneyError);
  });
});
