import { describe, expect, it } from 'vitest';
import { isUuid, parseReference } from './ids.js';

describe('ids and references (FR-DAT-04)', () => {
  it('recognises uuids', () => {
    expect(isUuid('3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90')).toBe(true);
    expect(isUuid('ORD-00000001')).toBe(false);
  });

  it('parses the four reference kinds', () => {
    expect(parseReference('ORD-00000001')).toEqual({ prefix: 'ORD', number: 1 });
    expect(parseReference('RFQ-000042')).toEqual({ prefix: 'RFQ', number: 42 });
    expect(parseReference('PO-000007')).toEqual({ prefix: 'PO', number: 7 });
  });

  it('rejects unknown prefixes and malformed values', () => {
    expect(parseReference('XYZ-1')).toBeNull();
    expect(parseReference('ORD-')).toBeNull();
    expect(parseReference('ORD-0')).toBeNull();
    expect(parseReference('ord-1')).toBeNull();
  });
});
