import { describe, expect, it } from 'vitest';
import { isRwandanMobile, normaliseRwandanMobile } from './phone.js';

describe('Rwandan mobile numbers (FR-PLT-01, TC-PLT-01)', () => {
  it('normalises the ways people write them', () => {
    for (const input of ['0788123456', '788123456', '250788123456', '+250788123456', '+250 788 123 456', ' +250-788-123-456 ', '(0788) 123 456']) {
      expect(normaliseRwandanMobile(input)).toBe('+250788123456');
    }
  });

  it('accepts the MTN and Airtel ranges', () => {
    for (const p of ['72', '73', '78', '79']) expect(normaliseRwandanMobile(`0${p}1234567`)).toBe(`+250${p}1234567`);
  });

  it('refuses other countries, landlines, other ranges and wrong lengths', () => {
    for (const input of ['+254712345678', '+256772123456', '+14155550100', '+250252123456', '0252123456', '0751234567', '0701234567', '078812345', '07881234567', '', 'phone', '+250 788 123 45a']) {
      expect(normaliseRwandanMobile(input)).toBeNull();
    }
  });

  it('tells whether a stored value is already normal', () => {
    expect(isRwandanMobile('+250788123456')).toBe(true);
    expect(isRwandanMobile('0788123456')).toBe(false);
  });
});
