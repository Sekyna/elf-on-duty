import { all, get, newId, now, run, tx } from "./db.ts";
import { config } from "./config.ts";
import { log } from "./activity.ts";
import { today } from "./dates.ts";
import { deleteFile } from "./storage.ts";
import { ingest, reindex, settle, writeFields } from "./documents.ts";
import { buildSamples, describe, HANDS_ON, renderSample } from "./samples.ts";
import type { Doc, FieldKey, User } from "./types.ts";

export function createUser(kind: User["kind"], name: string, timezone: string, passphraseHash: string | null = null): User {
  const id = newId();
  tx(() => {
    run("INSERT INTO users(id,kind,name,passphrase_hash,timezone,created_at,last_seen_at) VALUES (?,?,?,?,?,?,?)", id, kind, name, passphraseHash, timezone, now(), now());
    run("INSERT INTO preferences(user_id) VALUES (?)", id);
  });
  return get<User>("SELECT * FROM users WHERE id = ?", id)!;
}

/** A private demo workspace. Its files are pre-filed, and the feed says so: it never claims the Elf read them. */
export async function createDemo(timezone: string): Promise<User> {
  const user = createUser("demo", "there", timezone);
  const samples = buildSamples(today(timezone)).filter((s) => !HANDS_ON.includes(s.key));
  const files = await Promise.all(samples.map(renderSample));
  tx(() => {
    const docs = samples.map((s, i) => {
      const { doc } = ingest(user, s.file, files[i]!, "demo");
      run("UPDATE documents SET status='ready', doc_type=?, title=?, summary=?, body_text=?, processed_at=? WHERE id=?", s.type, s.title, s.summary, describe(s), now(), doc.id);
      writeFields(doc.id, [
        ...Object.entries(s.fields).map(([key, value]) => ({ key: key as FieldKey, value: value!, status: "ok" as const })),
        ...Object.entries(s.uncertain ?? {}).map(([key, value]) => ({ key: key as FieldKey, value: value!, status: "uncertain" as const, note: "The card shows 04/05, which could be 4 May or 5 April." })),
      ], "demo");
      return get<Doc>("SELECT * FROM documents WHERE id = ?", doc.id)!;
    });
    for (const d of docs) { reindex(d); settle(d); }
    run("DELETE FROM activity WHERE user_id = ?", user.id);
    // Older bills were paid; otherwise the demo opens with two alarming overdue notices.
    run("UPDATE deadlines SET status='completed', completed_at=? WHERE user_id=? AND type='bill_payment' AND due_date < ?", now(), user.id, today(timezone));
    log(user.id, "demo", `Demo workspace filled with ${docs.length} sample documents. ${config.demo.liveAi ? "Everything from here on is live." : "AI results are saved from an earlier real run. Matching, dates and checks are live."}`);
  });
  return user;
}

export function cleanUpDemos() {
  const cutoff = new Date(Date.now() - config.demo.ttlDays * 86_400_000).toISOString();
  for (const u of all<User>("SELECT * FROM users WHERE kind='demo' AND COALESCE(last_seen_at, created_at) < ?", cutoff)) removeUser(u.id);
}
export function removeUser(id: string) {
  const files = all<Doc>("SELECT * FROM documents WHERE user_id = ?", id);
  tx(() => { run("DELETE FROM document_search WHERE user_id = ?", id); run("DELETE FROM users WHERE id = ?", id); });
  files.forEach((d) => deleteFile(d.file));
}
