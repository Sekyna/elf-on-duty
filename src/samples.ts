import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { addDays, addMonths, formatDate } from "./dates.ts";
import type { DocType, FieldKey } from "./types.ts";

/** Fictional paperwork, dated relative to today so the deadlines are always live. Every page is marked as a sample. */
export interface Sample {
  key: string; file: string; title: string; type: DocType; summary: string; issuer: string; address: string; heading: string; tint: [number, number, number];
  rows: [string, string][]; items?: [string, string][]; total?: [string, string]; terms: string[];
  fields: Partial<Record<FieldKey, string>>; uncertain?: Partial<Record<FieldKey, string>>;
}
const long = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(Date.parse(`${d}T00:00:00Z`));

export function buildSamples(today: string): Sample[] {
  const laptopEnd = addDays(today, 12), laptopBought = addMonths(laptopEnd, -12);
  const headBought = addDays(today, -28), tvBought = addDays(addMonths(today, -8), 3);
  const bill = (key: string, due: string, amount: string, units: string): Sample => ({
    key, file: `lumen-electricity-${due.slice(0, 7)}.pdf`, title: `Lumen electricity bill, ${long(due).split(" ")[1]}`, type: "utility_bill", issuer: "Lumen Energy", address: "PO Box 118, Bristol, BS1 9XL", heading: "ELECTRICITY BILL", tint: [0.12, 0.36, 0.55],
    summary: `Electricity bill for GBP ${amount}, due ${long(due)}.`, rows: [["Account number", "LE-4471-0926"], ["Payment due date", long(due)], ["Electricity used", `${units} kWh`]],
    items: [["Electricity and standing charge", `GBP ${amount}`]], total: ["Amount due", `GBP ${amount}`], terms: ["Late payments may incur a GBP 12.00 charge. Questions: billing@lumen-energy.example"],
    fields: { merchant: "Lumen Energy", product: "Electricity", payment_due_date: due, amount, currency: "GBP", reference_number: "LE-4471-0926", contact_email: "billing@lumen-energy.example", spend_category: "energy", terms: "Late payments may incur a GBP 12.00 charge." },
  });
  const tomorrow = addDays(today, 1);
  return [
    { key: "laptop-receipt", file: "laptop-receipt.pdf", title: "Auralis Book 14 receipt", type: "receipt", issuer: "Fenwright Electronics", address: "14 Market Row, Leeds, LS1 6DT", heading: "SALES RECEIPT", tint: [0.16, 0.3, 0.24],
      summary: "Receipt for an Auralis Book 14 Pro laptop.", rows: [["Receipt number", "FW-208813"], ["Purchase date", long(laptopBought)], ["Payment", "Visa ending 4417"]],
      items: [["Auralis Book 14 Pro laptop, 16 GB / 512 GB", "GBP 1,149.00"], ["Serial number AB14-7QX2-90518", ""]], total: ["Total paid", "GBP 1,149.00"],
      terms: ["Unopened items may be returned within 30 days of purchase with this receipt.", "Help: support@fenwright.example or 0113 555 0142"],
      fields: { merchant: "Fenwright Electronics", product: "Auralis Book 14 Pro laptop", serial_number: "AB14-7QX2-90518", purchase_date: laptopBought, amount: "1149.00", currency: "GBP" } },
    { key: "laptop-warranty", file: "laptop-warranty.pdf", title: "Auralis limited warranty", type: "warranty", issuer: "Auralis Computing", address: "Customer Care, 8 Foundry Lane, Cambridge, CB1 3QA", heading: "LIMITED WARRANTY CERTIFICATE", tint: [0.38, 0.22, 0.14],
      summary: "12-month limited warranty.", rows: [["Product", "Auralis Book 14 Pro"], ["Serial number", "AB14-7QX2-90518"], ["Warranty length", "12 months"], ["Cover ends", long(laptopEnd)]],
      terms: ["Covers faults in materials and workmanship, including battery, display and keyboard.", "Does not cover accidental damage, liquid damage or normal wear.", "Claims must reach us before cover ends, with proof of purchase and a description of the fault.", "Claims: claims@auralis.example"],
      fields: { merchant: "Auralis Computing", product: "Auralis Book 14 Pro", serial_number: "AB14-7QX2-90518", warranty_expiry: laptopEnd, warranty_months: "12" } },
    { key: "headphones", file: "headphones-receipt.pdf", title: "Sonder headphones receipt", type: "receipt", issuer: "Tidewater Audio", address: "31 Quay Street, Bristol, BS1 4RB", heading: "ORDER RECEIPT", tint: [0.32, 0.2, 0.42],
      summary: "Receipt for Sonder Quiet One headphones with a 30-day return window.", rows: [["Order number", "TA-55190"], ["Purchase date", long(headBought)]],
      items: [["Sonder Quiet One wireless headphones", "GBP 229.00"]], total: ["Total paid", "GBP 229.00"], terms: ["Return within 30 days of purchase for a full refund. Items must be in original packaging.", "Returns: returns@tidewater.example"],
      fields: { merchant: "Tidewater Audio", product: "Sonder Quiet One wireless headphones", purchase_date: headBought, return_window_days: "30", amount: "229.00", currency: "GBP", reference_number: "TA-55190", contact_email: "returns@tidewater.example", spend_category: "electronics", terms: "Return within 30 days for a full refund, in original packaging." } },
    bill("electricity-1", addMonths(tomorrow, -2), "84.20", "296"), bill("electricity-2", addMonths(tomorrow, -1), "91.75", "325"), bill("electricity-3", tomorrow, "103.40", "371"),
    { key: "tv-receipt", file: "television-receipt.pdf", title: "Halcyon television receipt", type: "receipt", issuer: "Fenwright Electronics", address: "14 Market Row, Leeds, LS1 6DT", heading: "SALES RECEIPT", tint: [0.16, 0.3, 0.24],
      summary: "Receipt for a Halcyon Vista 55 television.", rows: [["Receipt number", "FW-211094"], ["Purchase date", long(tvBought)]], items: [["Halcyon Vista 55 television", "GBP 649.00"], ["Serial number HV55-3381-KD", ""]], total: ["Total paid", "GBP 649.00"],
      terms: ["Unopened items may be returned within 30 days of purchase with this receipt."],
      fields: { merchant: "Fenwright Electronics", product: "Halcyon Vista 55 television", serial_number: "HV55-3381-KD", purchase_date: tvBought, return_window_days: "30", amount: "649.00", currency: "GBP", reference_number: "FW-211094", contact_email: "support@fenwright.example", spend_category: "electronics" } },
    { key: "tv-warranty", file: "television-warranty.pdf", title: "Halcyon television warranty", type: "warranty", issuer: "Halcyon Home", address: "Service Centre, 2 Canal Road, Leeds, LS11 5PF", heading: "WARRANTY CERTIFICATE", tint: [0.38, 0.22, 0.14],
      summary: "24-month warranty that runs from the purchase date.", rows: [["Product", "Halcyon Vista 55 television"], ["Serial number", "HV55-3381-KD"], ["Warranty length", "24 months from date of purchase"]],
      terms: ["Covers panel, power supply and remote control faults. Excludes accidental damage.", "Keep your receipt as proof of purchase. Claims: care@halcyon.example"],
      fields: { merchant: "Halcyon Home", product: "Halcyon Vista 55 television", serial_number: "HV55-3381-KD", warranty_months: "24", contact_email: "care@halcyon.example", terms: "Covers panel, power supply and remote faults. Excludes accidental damage. Receipt required." } },
    { key: "streaming", file: "streaming-subscription.pdf", title: "Marlow streaming subscription", type: "subscription", issuer: "Marlow", address: "Marlow Media, London, EC2A 4NE", heading: "SUBSCRIPTION CONFIRMATION", tint: [0.55, 0.16, 0.24],
      summary: `Annual streaming plan that renews on ${long(addDays(today, 6))}.`, rows: [["Plan", "Marlow Annual"], ["Renews on", long(addDays(today, 6))]], items: [["Annual plan", "GBP 95.00"]], total: ["Renewal price", "GBP 95.00"], terms: ["Renews automatically. Cancel at least 24 hours before the renewal date."],
      fields: { merchant: "Marlow", product: "Marlow Annual", renewal_date: addDays(today, 6), amount: "95.00", currency: "GBP", spend_category: "entertainment", terms: "Renews automatically. Cancel at least 24 hours before renewal." } },
    { key: "coffee-warranty", file: "coffee-machine-warranty.pdf", title: "Brightwell coffee machine warranty", type: "warranty", issuer: "Brightwell", address: "Brightwell Care, Sheffield, S3 8GG", heading: "GUARANTEE CARD", tint: [0.42, 0.28, 0.1],
      summary: "Guarantee card with an ambiguous expiry date.", rows: [["Product", "Brightwell Crema 2"], ["Guarantee valid until", `04/05/${Number(today.slice(0, 4)) + 1}`]], terms: ["Keep this card in a safe place."],
      fields: { merchant: "Brightwell", product: "Brightwell Crema 2" }, uncertain: { warranty_expiry: `${Number(today.slice(0, 4)) + 1}-05-04` } },
  ];
}
/** What a visitor uploads themselves, so the demo shows real reading. */
export const HANDS_ON = ["laptop-receipt", "laptop-warranty"];

export async function renderSample(s: Sample): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`SAMPLE: ${s.title}`);
  pdf.setCreationDate(new Date(0)); pdf.setModificationDate(new Date(0)); // same day, same bytes, so duplicates are recognised
  const p = pdf.addPage([420, 595]), body = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.13, 0.15, 0.15), soft = rgb(0.42, 0.44, 0.44), tint = rgb(...s.tint);
  let y = 540;
  const text = (t: string, x: number, size: number, font: PDFFont = body, color = ink) => p.drawText(t, { x, y, size, font, color });
  const right = (t: string, size: number, font: PDFFont = body) => text(t, 384 - font.widthOfTextAtSize(t, size), size, font);
  p.drawRectangle({ x: 0, y: 583, width: 420, height: 12, color: tint });
  text(s.issuer, 36, 20, bold, tint); y -= 16; text(s.address, 36, 8.5, body, soft); y -= 38;
  text(s.heading, 36, 12, bold); y -= 24;
  for (const [k, v] of s.rows) { text(k, 36, 9.5, body, soft); text(v, 170, 9.5, bold); y -= 18; }
  y -= 8;
  if (s.items) {
    p.drawLine({ start: { x: 36, y: y + 6 }, end: { x: 384, y: y + 6 }, thickness: 0.6, color: soft }); y -= 14;
    for (const [k, v] of s.items) { text(k, 36, 10); if (v) right(v, 10); y -= 18; }
  }
  if (s.total) { p.drawLine({ start: { x: 36, y: y + 8 }, end: { x: 384, y: y + 8 }, thickness: 0.6, color: soft }); y -= 10; text(s.total[0], 36, 12, bold); right(s.total[1], 12, bold); y -= 30; }
  y -= 6;
  for (const t of s.terms) {
    let row = "";
    for (const w of t.split(" ")) { if (body.widthOfTextAtSize(`${row} ${w}`, 9) > 340) { text(row, 36, 9); y -= 13; row = w; } else row = row ? `${row} ${w}` : w; }
    text(row, 36, 9); y -= 18;
  }
  y = 26; text("SAMPLE DOCUMENT. Fictional companies and products, for demonstration only.", 36, 8, body, soft);
  return Buffer.from(await pdf.save());
}
export const describe = (s: Sample) => `${s.issuer}\n${s.heading}\n${s.rows.map((r) => r.join(": ")).join("\n")}\n${(s.items ?? []).map((r) => r.join(" ")).join("\n")}\n${s.total?.join(": ") ?? ""}\n${s.terms.join("\n")}`;
export { formatDate };
