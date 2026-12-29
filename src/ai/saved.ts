import fs from "node:fs";
import { config } from "../config.ts";
import { get, now, run } from "../db.ts";
import { addDays, today } from "../dates.ts";
import { fieldsOf } from "../deadlines.ts";
import { AiError } from "./client.ts";
import { fromTemplate, type Dates } from "./saved-format.ts";
import { prepareDraft, type DraftKind } from "./draft.ts";
import { buildSamples } from "../samples.ts";
import type { Doc, User } from "../types.ts";
import type { RawExtraction } from "./extract.ts";
import { ask, type Ref, type Reply } from "./chat.ts";

interface SavedAnswer { question: string; text: string; draft: { kind: DraftKind; subject: string; body: string; documents: string[] } | null }
const saved = JSON.parse(fs.readFileSync(new URL("./saved-demo.json", import.meta.url), "utf8")) as { recorded: string; readings: Record<string, RawExtraction>; answers: SavedAnswer[] };

/** Results recorded from a real run (scripts/record-demo.ts). Visitors see only these when live AI is off for them, and fall back to them when it can't answer. */
export const savedOnly = (user: User) => user.kind === "demo" && !config.demo.liveAi;
export const SAVED_QUESTIONS = saved.answers.map((a) => a.question);

export function savedReading(user: User, doc: Doc): RawExtraction {
  const day = today(user.timezone, new Date(doc.created_at)), sample = doc.source === "sample" ? buildSamples(day).find((s) => s.file === doc.original_name) : undefined, r = sample && saved.readings[sample.key];
  if (!r) throw new AiError("This demo can only open the sample papers it came with.");
  const f = (k: string) => buildSamples(day).find((s) => s.key === k)!.fields;
  return JSON.parse(fromTemplate(JSON.stringify(r), { laptop_bought: f("laptop-receipt").purchase_date!, laptop_end: f("laptop-warranty").warranty_expiry! }, day));
}

/** For a visitor: a live answer, or for the suggested questions a saved one, marked as such, when the AI can't answer just now. */
export async function visitorAnswer(user: User, question: string, onStep: (label: string) => void): Promise<Reply> {
  if (savedOnly(user)) return savedAnswer(user, question, onStep);
  try { return await ask(user, question, onStep); }
  catch (e) {
    if (!(e instanceof AiError)) throw e;
    if (!SAVED_QUESTIONS.includes(question)) throw new AiError(forVisitor(e.message));
    run("DELETE FROM chat_messages WHERE id=(SELECT MAX(id) FROM chat_messages WHERE user_id=?) AND role='user'", user.id); // the saved answer stores the question again
    return savedAnswer(user, question, onStep, "I couldn't answer this live just now, so here is an answer saved from an earlier real run.\n");
  }
}
/** A visitor's work isn't retried later, so nothing may promise that. */
export const forVisitor = (m: string) => m.replace("I'll try again on my next shift.", "Please try again in a few minutes.");

export async function savedAnswer(user: User, question: string, onStep: (label: string) => void, note = ""): Promise<Reply> {
  const a = saved.answers.find((x) => x.question === question);
  if (!a) throw new AiError("This public demo has saved answers to the suggested questions only. Please pick one of those.");
  const byName = (name: string) => get<Doc>("SELECT * FROM documents WHERE user_id=? AND original_name=? AND status='ready'", user.id, name);
  const names = [...new Set([...a.text.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1]!).concat(a.draft?.documents ?? []))];
  const docs = new Map(names.map((n) => [n, byName(n)]));
  if ([...docs.values()].some((d) => !d)) throw new AiError(names.some((n) => n.startsWith("laptop")) ? "I need the laptop receipt and its warranty first. You can hand both over on Home." : "The document this answer is about isn't here any more.");
  if ([...docs.values()].some((d) => Object.values(fieldsOf(d!.id)).some((f) => f.source === "user"))) throw new AiError("You've changed a detail on this paperwork, so the saved answer no longer fits it.");
  const day = today(user.timezone), v = (n: string, k: "purchase_date" | "warranty_expiry") => { const d = docs.get(n); return d ? fieldsOf(d.id)[k]?.value : undefined; };
  const dates: Dates = {}, bought = v("laptop-receipt.pdf", "purchase_date"), end = v("laptop-warranty.pdf", "warranty_expiry"), phones = v("headphones-receipt.pdf", "purchase_date");
  if (bought) dates.laptop_bought = bought;
  if (end) dates.laptop_end = end;
  if (phones) dates.phones_return = addDays(phones, 30);
  if ([dates.laptop_end, dates.phones_return].some((d) => d && d <= day)) throw new AiError("This saved answer is out of date for your workspace. Leave the demo and start a new one.");
  onStep("Opening a saved answer");
  const refs = [...a.text.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => docs.get(m[1]!)!), list: Ref[] = [...new Map(refs.map((d) => [d.id, { id: d.id, title: d.title, doc_type: d.doc_type }])).values()];
  const text = note + fromTemplate(a.text, dates, day).replace(/\[\[([^\]]+)\]\]/g, (_m, n: string) => `[[${docs.get(n)!.id}]]`);
  const draft = a.draft && await prepareDraft(user, a.draft.kind, a.draft.documents.map((n) => docs.get(n)!.id), "", { subject: fromTemplate(a.draft.subject, dates, day), body: fromTemplate(a.draft.body, dates, day) });
  run("INSERT INTO chat_messages(user_id, role, text, created_at) VALUES (?, 'user', ?, ?)", user.id, question, now());
  run("INSERT INTO chat_messages(user_id, role, text, refs, action_id, created_at) VALUES (?, 'assistant', ?, ?, ?, ?)", user.id, text, JSON.stringify(list), draft?.id ?? null, now());
  return { text, refs: list, actionId: draft?.id ?? null };
}
