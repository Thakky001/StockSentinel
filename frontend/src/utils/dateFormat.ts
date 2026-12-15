/**
 * Small date helpers for the dashboard. Dates from the API are ISO
 * (YYYY-MM-DD or full ISO timestamps); display them in Thai short form while
 * keeping the Gregorian year so they line up with the database.
 */

const THAI_MONTHS = [
  'ม.ค.',
  'ก.พ.',
  'มี.ค.',
  'เม.ย.',
  'พ.ค.',
  'มิ.ย.',
  'ก.ค.',
  'ส.ค.',
  'ก.ย.',
  'ต.ค.',
  'พ.ย.',
  'ธ.ค.',
];

/** Strips a time component from a date/datetime string. */
export function toDateOnly(value?: string | null): string {
  if (!value) return '';
  return value.includes('T') ? value.split('T')[0] : value;
}

/** "11 ธ.ค. 2026" — falls back to the raw string for unexpected formats. */
export function formatDateLabel(value?: string | null): string {
  const iso = toDateOnly(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const [, year, month, day] = match;
  return `${parseInt(day, 10)} ${THAI_MONTHS[parseInt(month, 10) - 1]} ${year}`;
}

/** "11 ธ.ค." — compact form for table cells. */
export function formatDayMonth(value?: string | null): string {
  const iso = toDateOnly(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const [, , month, day] = match;
  return `${parseInt(day, 10)} ${THAI_MONTHS[parseInt(month, 10) - 1]}`;
}
