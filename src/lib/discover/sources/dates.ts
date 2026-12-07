/**
 * A date-only posting date ("2026-12-06") as the end of that day in Pacific time, so a job posted
 * yesterday is still inside a 24-hour window. Null when it isn't a date.
 */
export function endOfDay(value: string | null | undefined): Date | null {
  if (!value || !/^\d{4}-\d\d-\d\d$/.test(value)) return null;
  const d = new Date(`${value}T23:59:59-08:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Any date a source gives (ISO, RSS's "Sun, 06 Dec 2026 20:20:07 +0000", epoch seconds); date-only values via endOfDay. */
export function parseDate(value: unknown): Date | null {
  if (typeof value === "number") return value > 0 ? new Date(value < 1e12 ? value * 1000 : value) : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const s = value.trim();
  if (/^\d{4}-\d\d-\d\d$/.test(s)) return endOfDay(s);
  // ISO times without a zone (Remotive's "2026-12-04T16:53:08") are UTC.
  const d = new Date(/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(s) ? `${s}Z` : s);
  return Number.isNaN(d.getTime()) ? null : d;
}
