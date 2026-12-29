import "./helpers.ts";
import test from "node:test";
import assert from "node:assert/strict";
const { addMonths, isDate, localTimeToUtc, today } = await import("../src/dates.ts");
const { validate, normalise } = await import("../src/ai/extract.ts");
const { deriveDeadlines, bucketOf } = await import("../src/deadlines.ts");
const { relate } = await import("../src/relations.ts");
const { checkpoint } = await import("../src/notifications.ts");
const { onlyKnownNumbers } = await import("../src/ai/briefing.ts");
const { sniff, cleanName } = await import("../src/storage.ts");
const { cronFor } = await import("../src/schedule.ts");

const F = (o: Record<string, string>, status = "ok") => Object.fromEntries(Object.entries(o).map(([key, value]) => [key, { key, value, status }])) as any;
const D = (doc_type: string, title = "Doc") => ({ id: title, title, doc_type }) as any;
const raw = (fields: any[]) => ({ doc_type: "receipt", title: "t", summary: "s", text: "", fields: fields.map((f) => ({ confidence: "high", evidence: "", note: null, ...f })) }) as any;

test("month arithmetic clamps to month end", () => {
  assert.equal(addMonths("2027-01-31", 1), "2027-02-28");
  assert.equal(addMonths("2028-02-29", 12), "2029-02-28");
  assert.equal(addMonths("2026-12-15", 1), "2027-01-15");
  assert.equal(addMonths("2026-03-31", -1), "2026-02-28");
});
test("only real calendar dates are accepted", () => {
  for (const d of ["2026-02-30", "2026-13-01", "26-01-01", "2026-1-1", "", null, "tomorrow"]) assert.equal(isDate(d), false, String(d));
  assert.equal(isDate("2028-02-29"), true);
});
test("today follows the person's timezone", () => {
  const t = new Date("2026-12-28T23:30:00Z");
  assert.equal(today("Europe/London", t), "2026-12-28"); assert.equal(today("Africa/Lagos", t), "2026-12-29"); assert.equal(today("America/Los_Angeles", t), "2026-12-28");
});
test("the daily shift keeps local time across daylight saving and half-hour zones", () => {
  assert.equal(localTimeToUtc(8, 0, "Europe/London", new Date("2027-01-10T12:00:00Z")).hour, 8);
  assert.equal(localTimeToUtc(8, 0, "Europe/London", new Date("2027-07-10T12:00:00Z")).hour, 7);
  assert.equal(cronFor({ schedule: "daily", schedule_hour: 8, schedule_minute: 0 }, "Asia/Kolkata", new Date("2027-01-10T12:00:00Z")), "30 2 * * *");
  assert.equal(cronFor({ schedule: "hourly", schedule_hour: 8, schedule_minute: 0 }, "UTC"), "0 * * * *");
});
test("the wake-up time can be any minute, in the person's own timezone", () => {
  const c = (schedule: "daily" | "six_hours", h: number, m: number, tz: string, at = "2027-01-10T12:00:00Z") => cronFor({ schedule, schedule_hour: h, schedule_minute: m }, tz, new Date(at));
  assert.equal(c("daily", 7, 25, "Africa/Lagos"), "25 6 * * *"); assert.equal(c("daily", 0, 5, "Africa/Lagos"), "5 23 * * *"); assert.equal(c("daily", 7, 25, "Asia/Kathmandu"), "40 1 * * *");
  assert.equal(c("six_hours", 7, 25, "Africa/Lagos"), "25 0,6,12,18 * * *"); assert.equal(c("daily", 7, 25, "Europe/London", "2027-07-10T12:00:00Z"), "25 6 * * *");
  assert.equal(c("daily", 1, 30, "Europe/London", "2027-03-27T12:00:00Z"), "30 0 * * *", "a time skipped by the clock change uses the next real one");
});
test("impossible or contradictory readings become questions, not facts", () => {
  const f = Object.fromEntries(validate(raw([
    { key: "purchase_date", value: "2026-02-30" }, { key: "amount", value: "1,149.00" }, { key: "currency", value: "gbp" }, { key: "warranty_expiry", value: "2027-01-01", confidence: "medium" },
  ]), "2026-12-28").map((x) => [x.key, x]));
  assert.equal(f.purchase_date!.value, null); assert.equal(f.purchase_date!.status, "uncertain");
  assert.equal(f.amount!.value, null); assert.equal(f.currency!.value, "GBP"); assert.equal(f.warranty_expiry!.status, "uncertain");
  const g = validate(raw([{ key: "purchase_date", value: "2026-01-01" }, { key: "warranty_months", value: "12" }, { key: "warranty_expiry", value: "2028-01-01" }]), "2026-12-28");
  assert.equal(g.find((x) => x.key === "warranty_expiry")!.status, "uncertain");
  assert.equal(validate(raw([{ key: "purchase_date", value: "2027-06-01" }]), "2026-12-28")[0]!.status, "uncertain");
  assert.equal(normalise("contact_email", "a@b.example\nbcc: x@y.z"), null);
});
test("no terms, no deadline: policies are never assumed", () => {
  assert.deepEqual(deriveDeadlines(D("receipt"), F({ purchase_date: "2026-12-01", merchant: "Shop" }), []), []);
  assert.deepEqual(deriveDeadlines(D("warranty"), F({ warranty_months: "12" }), []), []);
});
test("deadlines say how they are known", () => {
  const [r] = deriveDeadlines(D("receipt"), F({ purchase_date: "2026-12-01", return_window_days: "30" }), []);
  assert.equal(r!.due, "2026-12-31"); assert.equal(r!.basis, "calculated");
  const [w] = deriveDeadlines(D("warranty"), F({ warranty_expiry: "2027-01-09" }), []); assert.equal(w!.basis, "stated");
  const [c] = deriveDeadlines(D("warranty"), F({ warranty_expiry: "2027-01-09" }, "confirmed"), []); assert.equal(c!.basis, "confirmed");
  const [u] = deriveDeadlines(D("warranty"), F({ warranty_expiry: "2027-01-09" }, "uncertain"), []); assert.equal(u!.unsure, true);
});
test("a warranty borrows its start from the linked receipt, and only one document owns the deadline", () => {
  const receipt = { doc: D("receipt", "Receipt"), fields: F({ purchase_date: "2026-04-30", warranty_months: "24" }) }, cert = { doc: D("warranty", "Card"), fields: F({ warranty_months: "24" }) };
  const [w] = deriveDeadlines(cert.doc, cert.fields, [receipt]);
  assert.equal(w!.due, "2028-04-30"); assert.match(w!.explanation, /linked document "Receipt"/);
  assert.equal(deriveDeadlines(receipt.doc, receipt.fields, [cert]).length, 0);
});
test("documents are matched on printed evidence only", () => {
  const r = { doc: D("receipt"), f: F({ product: "Auralis Book 14 Pro laptop", serial_number: "AB14-7QX2-90518" }) };
  assert.match(relate(r, { doc: D("warranty"), f: F({ product: "Auralis Book", serial_number: "ab14 7qx2 90518" }) })!.reason, /serial/);
  assert.ok(relate(r, { doc: D("warranty"), f: F({ product: "Auralis Book 14 Pro" }) }));
  assert.equal(relate(r, { doc: D("warranty"), f: F({ product: "Auralis Book 14 Pro", serial_number: "ZZ99-0000-11111" }) }), null);
  assert.equal(relate(r, { doc: D("warranty"), f: F({ product: "Halcyon Vista 55 television" }) }), null);
  assert.equal(relate(r, { doc: D("receipt"), f: F({ product: "Auralis Book 14 Pro laptop" }) }), null);
});
test("reminder checkpoints catch up after a missed day without repeating", () => {
  const o = [7, 3, 1, 0];
  assert.deepEqual([9, 7, 5, 3, 2, 1, 0].map((n) => checkpoint(n, o, true)), [null, 7, 7, 3, 3, 1, 0]);
  assert.equal(checkpoint(-1, o, true), -1); assert.equal(checkpoint(-1, o, false), null); assert.equal(checkpoint(-40, o, true), null);
});
test("a passed return window is history, an unpaid bill is overdue", () => {
  const d = (type: any, due_date: string) => ({ type, due_date, status: "open" }) as any;
  assert.equal(bucketOf(d("return_window", "2026-12-01"), "2026-12-28"), "completed"); assert.equal(bucketOf(d("bill_payment", "2026-12-01"), "2026-12-28"), "overdue");
  assert.equal(bucketOf(d("custom", "2026-12-28"), "2026-12-28"), "today"); assert.equal(bucketOf(d("custom", "2027-01-04"), "2026-12-28"), "week");
});
test("model wording with a number we didn't supply is rejected", () => {
  assert.equal(onlyKnownNumbers("Ends in 2 days", '{"a":"in 2 days"}'), true); assert.equal(onlyKnownNumbers("Ends in 3 days", '{"a":"in 2 days"}'), false);
});
test("file types come from the bytes, names are made safe", () => {
  assert.equal(sniff(Buffer.from("%PDF-1.7"))!.ext, "pdf"); assert.equal(sniff(Buffer.from("<html><script>")), null);
  assert.equal(cleanName("../../etc/passwd"), "passwd"); assert.equal(cleanName('a"\r\nX: y.pdf'), "aX y.pdf"); assert.equal(cleanName(".."), "document");
});
