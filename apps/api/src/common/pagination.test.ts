import { describe, expect, it } from 'vitest';
import { ApiError } from './errors';
import { decodeCursor, encodeCursor, parseListQuery, toPage } from './pagination';

const fieldsOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).code).toBe('invalid_query');
    return (e as ApiError).errors?.map((x) => `${x.field}:${x.code}`);
  }
  throw new Error('expected invalid_query');
};

describe('parseListQuery', () => {
  it('defaults to 25 rows, no cursor and the default sort', () => {
    expect(parseListQuery({}, { defaultSort: '-created_at' })).toEqual({
      limit: 25,
      cursor: null,
      filters: {},
      sort: { field: 'created_at', direction: 'desc' },
    });
  });

  it('reads limit, cursor, known filters and sort', () => {
    const cursor = encodeCursor({ created_at: '2026-12-01T08:00:00Z', id: 'x' });
    const q = parseListQuery({ limit: '100', cursor, status: 'paid', sort: '-created_at' }, { filters: ['status'], sorts: ['created_at'] });
    expect(q).toEqual({
      limit: 100,
      cursor: { created_at: '2026-12-01T08:00:00Z', id: 'x' },
      filters: { status: 'paid' },
      sort: { field: 'created_at', direction: 'desc' },
    });
  });

  it('refuses limits outside 1 to 100', () => {
    for (const limit of ['0', '101', '-1', '2.5', 'ten', '']) expect(fieldsOf(() => parseListQuery({ limit }))).toEqual(['limit:out_of_range']);
  });

  it('refuses an unknown filter, a malformed cursor, an unknown sort and repeats, all in one answer', () => {
    expect(
      fieldsOf(() =>
        parseListQuery({ colour: 'red', cursor: 'not!base64', sort: 'price', status: ['a', 'b'] }, { filters: ['status'], sorts: ['created_at'] }),
      ),
    ).toEqual(['colour:unknown_parameter', 'cursor:malformed', 'sort:unknown_sort', 'status:repeated']);
  });

  it('treats sort as an unknown parameter on a list without sorting', () => {
    expect(fieldsOf(() => parseListQuery({ sort: 'created_at' }))).toEqual(['sort:unknown_parameter']);
  });
});

describe('cursors', () => {
  it('round-trip and reject anything that is not an object of scalars', () => {
    expect(decodeCursor(encodeCursor({ a: 1, b: 'x', c: null }))).toEqual({ a: 1, b: 'x', c: null });
    expect(decodeCursor(Buffer.from('[1]').toString('base64url'))).toBeNull();
    expect(decodeCursor(Buffer.from('{"a":{"b":1}}').toString('base64url'))).toBeNull();
    expect(decodeCursor(Buffer.from('nope').toString('base64url'))).toBeNull();
  });
});

describe('toPage', () => {
  const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];

  it('uses the extra row only to say there is more', () => {
    const page = toPage(rows, 2, (r) => ({ id: r.id }));
    expect(page.data).toEqual([{ id: 1 }, { id: 2 }]);
    expect(page.page.has_more).toBe(true);
    expect(decodeCursor(page.page.next_cursor ?? '')).toEqual({ id: 2 });
  });

  it('ends with a null cursor', () => {
    expect(toPage(rows, 3, (r) => ({ id: r.id }))).toEqual({ data: rows, page: { next_cursor: null, has_more: false } });
  });
});
