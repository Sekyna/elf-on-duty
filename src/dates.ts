/** All deadline arithmetic lives here, on plain YYYY-MM-DD strings. No model output is ever used as arithmetic. */
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDate(s: string | null | undefined): s is string {
  const m = ISO.exec(s ?? "");
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1980 || y > 2100) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

const utc = (s: string) => Date.parse(`${s}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export function today(timezone: string, at = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}
export const addDays = (s: string, n: number) => iso(utc(s) + n * 86_400_000);

/** Adds calendar months, clamping to month end: Jan 31 + 1 month = Feb 28/29. */
export function addMonths(s: string, n: number): string {
  const [y, m, d] = s.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return iso(Date.UTC(y, m - 1 + n, Math.min(d, last)));
}
/** Whole days from a to b (positive when b is later). */
export const daysBetween = (a: string, b: string) => Math.round((utc(b) - utc(a)) / 86_400_000);

export const formatDate = (s: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(utc(s));

export function relativeDays(n: number): string {
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n === -1) return "yesterday";
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

export function isTimezone(tz: string): boolean {
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
}

/** The UTC hour and minute at which a local wall-clock hour next occurs. Used to keep daily cron correct across DST. */
export function localHourToUtc(hour: number, timezone: string, at = new Date()): { hour: number; minute: number } {
  for (let i = 0; i < 24 * 4 + 1; i++) {
    const t = new Date(Math.ceil(at.getTime() / 900_000) * 900_000 + i * 900_000);
    const p = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(t);
    if (p === `${String(hour).padStart(2, "0")}:00`) return { hour: t.getUTCHours(), minute: t.getUTCMinutes() };
  }
  return { hour, minute: 0 };
}
