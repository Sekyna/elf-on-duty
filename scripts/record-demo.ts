/**
 * Records the public demo's AI results from a real run, using only the built-in sample papers.
 * Run it on a Sprite with an AI connector and a throwaway data folder:
 *   ELF_DEMO_LIVE_AI=1 ELF_DATA_DIR=$(mktemp -d) node scripts/record-demo.ts > src/ai/saved-demo.json
 */
import { config } from "../src/config.ts";
import { all, get, run } from "../src/db.ts";
import { createDemo } from "../src/demo.ts";
import { ingest, processDocument } from "../src/documents.ts";
import { extract } from "../src/ai/extract.ts";
import { ask } from "../src/ai/chat.ts";
import { toTemplate, type Dates } from "../src/ai/saved-format.ts";
import { buildSamples, renderSample } from "../src/samples.ts";
import { addDays, today as todayIn } from "../src/dates.ts";
import { usesGemini } from "../src/ai/think.ts";

const QUESTIONS = ["What should I know about my laptop?", "Can I still return my headphones?", "Draft a warranty claim for my laptop. The screen flickers."];
config.openrouterModel = ""; // the recording is labelled as Gemini, so nothing else may answer
if (!(await usesGemini())) throw new Error("Gemini isn't connected here.");
const user = await createDemo("UTC"), day = todayIn("UTC"), samples = buildSamples(day), by = (k: string) => samples.find((s) => s.key === k)!;
const bought = by("laptop-receipt").fields.purchase_date!, phones = by("headphones").fields.purchase_date!;
const dates: Dates = { laptop_bought: bought, laptop_return: addDays(bought, 30), laptop_end: by("laptop-warranty").fields.warranty_expiry!, phones_bought: phones, phones_return: addDays(phones, 30) };
const clean = <T>(v: T): T => JSON.parse(toTemplate(JSON.stringify(v), dates, day));
const readings: Record<string, unknown> = {};
for (const key of ["laptop-receipt", "laptop-warranty"]) {
  const bytes = await renderSample(by(key));
  readings[key] = clean(await extract(user, "application/pdf", bytes));
  const { doc } = ingest(user, by(key).file, bytes, "sample");
  if (!(await processDocument(user, doc.id))) throw new Error(`could not read ${key}`);
}
const names = new Map(all<{ id: string; original_name: string }>("SELECT id, original_name FROM documents WHERE user_id=?", user.id).map((d) => [d.id, d.original_name]));
const answers = [];
for (const question of QUESTIONS) {
  run("DELETE FROM chat_messages WHERE user_id=?", user.id);
  const r = await ask(user, question, () => {});
  const a = r.actionId ? get<{ kind: string; subject: string; body: string; document_ids: string }>("SELECT kind, subject, body, document_ids FROM actions WHERE id=?", r.actionId)! : null;
  answers.push(clean({ question, text: r.text.replace(/\[\[([0-9a-f-]{36})\]\]/g, (_m, id: string) => `[[${names.get(id)}]]`),
    draft: a && { kind: a.kind, subject: a.subject, body: a.body, documents: (JSON.parse(a.document_ids) as string[]).map((id) => names.get(id)) } }));
}
console.log(JSON.stringify({ recorded: day, by: "Google Gemini", readings, answers }, null, 1));
