// Timestamps are stored and sent in UTC and shown in Africa/Kigali time (FR-DAT-03).
// The API sends ISO 8601 in UTC with a trailing Z (DB spec 10.1).

export const DISPLAY_TIME_ZONE = 'Africa/Kigali';

export function toUtcIso(date: Date): string {
  if (Number.isNaN(date.getTime())) throw new RangeError('invalid date');
  return date.toISOString();
}

export function parseUtcIso(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value)) {
    throw new RangeError(`expected ISO 8601 UTC with a trailing Z, got ${value}`);
  }
  return new Date(value);
}

// Kigali wall-clock parts for a moment, for screens and documents.
export function kigaliParts(date: Date): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: DISPLAY_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') };
}
