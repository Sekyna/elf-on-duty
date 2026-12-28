import { daysBetween } from "../dates.ts";

/** Dates in a saved result are kept as {{name:format}}, so a recording made on one day is right on another. */
const f = (o: Intl.DateTimeFormatOptions, l = "en-GB") => (d: string) => new Intl.DateTimeFormat(l, { timeZone: "UTC", ...o }).format(Date.parse(`${d}T00:00:00Z`));
const FORMATS: Record<string, (d: string) => string> = {
  full: f({ weekday: "long", day: "numeric", month: "long", year: "numeric" }),
  weekday: f({ weekday: "short", day: "numeric", month: "short", year: "numeric" }),
  us: f({ day: "numeric", month: "long", year: "numeric" }, "en-US"),
  long: f({ day: "numeric", month: "long", year: "numeric" }),
  short: f({ day: "numeric", month: "short", year: "numeric" }),
  iso: (d) => d,
};
export type Dates = Record<string, string>;
const days = (today: string, d: string) => { const n = Math.abs(daysBetween(today, d)); return `${n} day${n === 1 ? "" : "s"}`; };

export function toTemplate(text: string, dates: Dates, today: string): string {
  for (const [fmt, show] of Object.entries(FORMATS)) for (const [name, d] of Object.entries(dates)) text = text.replaceAll(show(d), `{{${name}:${fmt}}}`);
  for (const [name, d] of Object.entries(dates)) if (d > today) text = text.replace(new RegExp(`\\b${days(today, d)}\\b`, "g"), `{{${name}:days}}`);
  return text;
}
export function fromTemplate(text: string, dates: Dates, today: string): string {
  return text.replace(/\{\{(\w+):(\w+)\}\}/g, (_m, name: string, fmt: string) => {
    const d = dates[name];
    if (!d) throw new Error(`saved result needs a date for ${name}`);
    return fmt === "days" ? days(today, d) : FORMATS[fmt]!(d);
  });
}
