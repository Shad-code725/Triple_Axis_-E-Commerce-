// Money is an integer amount in the smallest unit of its currency, plus a currency code (FR-DAT-01, ADR-06).
// RWF has no minor unit, so an RWF amount is whole francs. Other currencies may use other exponents.

export interface Money {
  readonly amount: number;
  readonly currency: string;
}

export const BASE_CURRENCY = 'RWF';

const CURRENCY_CODE = /^[A-Z]{3}$/;

export class MoneyError extends Error {
  override name = 'MoneyError';
}

export function money(amount: number, currency: string = BASE_CURRENCY): Money {
  if (!Number.isSafeInteger(amount)) {
    throw new MoneyError(`amount must be a safe integer in the smallest unit, got ${amount}`);
  }
  if (!CURRENCY_CODE.test(currency)) {
    throw new MoneyError(`currency must be a three-letter ISO 4217 code, got ${currency}`);
  }
  return Object.freeze({ amount, currency });
}

function sameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new MoneyError(`currency mismatch: ${a.currency} and ${b.currency}`);
  }
}

export function add(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(a.amount + b.amount, a.currency);
}

export function subtract(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(a.amount - b.amount, a.currency);
}

export function sum(items: readonly Money[], currency: string = BASE_CURRENCY): Money {
  return items.reduce((total, m) => add(total, m), money(0, currency));
}

export function compare(a: Money, b: Money): -1 | 0 | 1 {
  sameCurrency(a, b);
  return a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0;
}
