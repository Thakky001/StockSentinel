/**
 * Data-freshness helpers shared by the API and health endpoints.
 *
 * A screener scan is considered stale after STALE_AFTER_DAYS calendar days.
 * Weekly scans normally land every Saturday, so 9 days gives one weekend of
 * slack before the dashboard starts warning the user.
 */

export const STALE_AFTER_DAYS = 9;

export type DataSource = 'live' | 'file' | 'mock';

export interface Freshness {
  scan_date: string;
  scan_age_days: number;
  is_stale: boolean;
  stale_after_days: number;
}

/** Normalizes any Date object or ISO timestamp string into YYYY-MM-DD. */
export function toDateOnlyString(val: unknown): string {
  if (!val) return '';
  if (val instanceof Date) {
    const year = val.getUTCFullYear();
    const month = String(val.getUTCMonth() + 1).padStart(2, '0');
    const day = String(val.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  const str = String(val);
  return str.includes('T') ? str.split('T')[0] : str.slice(0, 10);
}

/** Computes age in whole days (UTC) and whether the scan is stale. */
export function computeFreshness(scanDate: unknown, now: Date = new Date()): Freshness {
  const iso = toDateOnlyString(scanDate);
  const parsedMs = Date.parse(`${iso}T00:00:00Z`);
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const ageDays = Number.isFinite(parsedMs)
    ? Math.max(0, Math.floor((todayUtc - parsedMs) / 86_400_000))
    : 0;

  return {
    scan_date: iso,
    scan_age_days: ageDays,
    is_stale: ageDays > STALE_AFTER_DAYS,
    stale_after_days: STALE_AFTER_DAYS,
  };
}
