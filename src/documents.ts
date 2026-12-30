import { all, get, newId, now, run, tx } from "./db.ts";
import { config } from "./config.ts";
import { log } from "./activity.ts";
import { cleanName, deleteFile, readFile, saveFile, UserError } from "./storage.ts";
import { askAboutDates, extract, normalise, validate } from "./ai/extract.ts";
import { AiError } from "./ai/client.ts";
import { forVisitor, savedOnly, savedReading } from "./ai/saved.ts";
import { formatDate, today } from "./dates.ts";
import { fieldsOf, linkedDocs, syncDeadlines } from "./deadlines.ts";
import { linkDocument } from "./relations.ts";
import { boxReady, uploadToBox } from "./connectors/box.ts";
import { FIELD_LABELS, type Doc, type Field, type FieldKey, type User } from "./types.ts";

export const getDoc = (userId: string, id: string) => get<Doc>("SELECT * FROM documents WHERE id = ? AND user_id = ?", id, userId);
export function mustDoc(userId: string, id: string): Doc {
  const d = getDoc(userId, id);
  if (!d) throw new UserError("I can't find that document.", 404);
  return d;
}
const MAX_TRIES = 4;

/** Stores the original before anything else happens, so nothing is lost if reading it fails. */
export function ingest(user: User, name: string, bytes: Buffer, source: Doc["source"]): { doc: Doc; duplicate: boolean } {
  const limit = { demo: config.demo.maxDocs, member: config.member.maxDocs, owner: config.maxDocsPerUser }[user.kind];
  if (user.kind === "member" && get<{ n: number }>("SELECT COALESCE(SUM(size),0) AS n FROM documents WHERE user_id = ?", user.id)!.n + bytes.length > config.member.maxBytes) throw new UserError(`That would go over the ${config.member.maxBytes / 1024 / 1024} MB of space each account has. Delete a document you no longer need first.`, 413);
  if (get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE user_id = ?", user.id)!.n >= limit) throw new UserError(`That's the limit of ${limit} documents for this workspace.`, 429);
  const id = newId(), f = saveFile(id, bytes), clean = cleanName(name);
  const twin = get<Doc>("SELECT * FROM documents WHERE user_id = ? AND sha256 = ?", user.id, f.sha256);
  if (twin) { deleteFile(f.file); return { doc: twin, duplicate: true }; }
  try {
    run("INSERT INTO documents(id,user_id,title,original_name,mime,size,sha256,file,source,status,box_state,created_at) VALUES (?,?,?,?,?,?,?,?,?,'queued',?,?)",
      id, user.id, clean.replace(/\.[a-z0-9]+$/i, ""), clean, f.mime, bytes.length, f.sha256, f.file, source, user.kind === "owner" && source !== "box" ? "pending" : "none", now());
  } catch (e) { deleteFile(f.file); throw e; }
  log(user.id, "document", source === "box" ? `Picked up "${clean}" from your Box inbox.` : `Received "${clean}".`, { documentId: id });
  return { doc: getDoc(user.id, id)!, duplicate: false };
}

export function writeFields(docId: string, fields: { key: FieldKey; value: string | null; status: Field["status"]; confidence?: string | null; evidence?: string | null; note?: string | null }[], source: "ai" | "demo") {
  // What the user confirmed is authoritative: a re-read never replaces it.
  run("DELETE FROM document_fields WHERE document_id = ? AND source != 'user'", docId);
  for (const f of fields) run(`INSERT INTO document_fields(document_id,key,value,status,source,confidence,evidence,note,updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(document_id,key) DO NOTHING`,
    docId, f.key, f.value, f.status, source, f.confidence ?? null, f.evidence ?? null, f.note ?? null, now());
}

export function reindex(doc: Doc) {
  const f = fieldsOf(doc.id);
  run("DELETE FROM document_search WHERE document_id = ?", doc.id);
  run("INSERT INTO document_search(document_id, user_id, content) VALUES (?,?,?)", doc.id, doc.user_id,
    [doc.title, doc.original_name, doc.doc_type.replaceAll("_", " "), doc.summary, ...Object.values(f).map((x) => x.value), doc.body_text].filter(Boolean).join("\n"));
}

/** Everything that follows from a document's fields: relationships, then deadlines for it and its relatives. */
export function settle(doc: Doc) {
  const before = linkedDocs(doc.id);
  for (const l of linkDocument(doc)) log(doc.user_id, "link", `Matched "${doc.title}" with "${l.other.title}". ${l.reason}`, { documentId: doc.id });
  const affected = new Map([doc, ...before, ...linkedDocs(doc.id)].map((d) => [d.id, d as Doc]));
  for (const d of affected.values()) {
    const r = syncDeadlines(d);
    for (const x of r.created) log(doc.user_id, "deadline", `Now tracking: ${x.title}, ${formatDate(x.due_date)}${x.basis === "calculated" ? " (calculated)" : ""}.`, { documentId: d.id, deadlineId: x.id, status: x.needs_confirmation ? "attention" : "ok" });
    for (const x of r.changed) log(doc.user_id, "deadline", `Moved ${x.title} to ${formatDate(x.due_date)}.`, { documentId: d.id, deadlineId: x.id });
  }
}

/** Reads one queued document. The claim is atomic, so the web service and the scheduled agent never read the same one twice. */
export async function processDocument(user: User, id: string): Promise<boolean> {
  const before = getDoc(user.id, id)?.error;
  const doc = get<Doc>("UPDATE documents SET status='processing', claimed_at=?, attempts=attempts+1, error=NULL WHERE id=? AND user_id=? AND status='queued' RETURNING *", now(), id, user.id);
  if (!doc) return false;
  const visitor = user.kind === "demo"; let saved = savedOnly(user), backup = false;
  // The backup AI is less accurate. Samples have a saved reading instead, and the owner's papers wait for one more try first.
  const mayBackUp = visitor ? doc.source !== "sample" : user.kind === "member" || !!before;
  if (!before) log(user.id, "reading", `${saved ? "Opening the saved reading of" : "Reading"} "${doc.title}".`, { status: "working", documentId: id });
  try {
    const raw = saved ? savedReading(user, doc) : await extract(user, doc.mime, readFile(doc.file), id, mayBackUp ? () => { backup = true; } : undefined).catch((e) => {
      if (!visitor || doc.source !== "sample" || !(e instanceof AiError)) throw e;
      log(user.id, "reading", "The live AI couldn't read this one just now, so I'm using a reading saved from an earlier real run.", { documentId: id });
      saved = true; return savedReading(user, doc);
    });
    const checked = validate(raw, today(user.timezone)), fields = backup ? askAboutDates(checked) : checked;
    if (!getDoc(user.id, id)) return false; // deleted while being read
    tx(() => {
      run("UPDATE documents SET status='ready', doc_type=?, title=?, summary=?, body_text=?, processed_at=?, claimed_at=NULL, read_by_backup=? WHERE id=?",
        raw.doc_type, raw.title.trim().slice(0, 120) || doc.title, raw.summary.slice(0, 800), raw.text.slice(0, 12_000), now(), backup ? 1 : 0, id);
      writeFields(id, fields, "ai");
      const fresh = getDoc(user.id, id)!;
      reindex(fresh);
      const good = fields.filter((f) => f.status === "ok"), unsure = fields.filter((f) => f.status === "uncertain");
      log(user.id, "extracted", `${saved ? "Opened the saved reading of" : "Read"} "${fresh.title}": found ${good.slice(0, 4).map((f) => FIELD_LABELS[f.key]).join(", ") || "no clear details"}${good.length > 4 ? ` and ${good.length - 4} more` : ""}.`, { documentId: id });
      if (unsure.length) log(user.id, "uncertain", `Not sure about the ${unsure.map((f) => FIELD_LABELS[f.key]).join(", ")} on "${fresh.title}". Please check.`, { status: "attention", documentId: id });
      if (backup) log(user.id, "uncertain", `My backup AI read "${fresh.title}", and it can miss a date. Please compare it with the original.`, { status: "attention", documentId: id });
      settle(fresh);
    });
  } catch (e) {
    const err = e instanceof AiError ? e : new AiError("Something went wrong while reading this document.");
    if (!(e instanceof AiError)) console.error("processing failed:", e);
    if (visitor) err.message = forVisitor(err.message);
    const retry = !visitor && (err.setup || (err.transient && doc.attempts < MAX_TRIES)); // visitors get a Try again button instead of retries that use up everyone's allowance
    run("UPDATE documents SET status=?, error=?, claimed_at=NULL, attempts=attempts-? WHERE id=?", retry ? "queued" : "failed", err.message, err.setup ? 1 : 0, id);
    if (before !== err.message) log(user.id, "reading", `Couldn't read "${doc.title}". ${err.message}`, { status: "error", documentId: id });
    return false;
  }
  await storeInBox(user, getDoc(user.id, id)!);
  return true;
}

export async function storeInBox(user: User, doc: Doc): Promise<boolean> {
  if (user.kind !== "owner" || !["pending", "failed"].includes(doc.box_state) || !(await boxReady())) return false;
  if (!run("UPDATE documents SET box_state='uploading', claimed_at=? WHERE id=? AND box_state IN ('pending','failed')", now(), doc.id)) return false;
  try {
    const fileId = await uploadToBox(doc.doc_type, doc.original_name, readFile(doc.file), doc.mime);
    run("UPDATE documents SET box_state='stored', box_file_id=?, box_error=NULL, claimed_at=NULL WHERE id=?", fileId, doc.id);
    log(user.id, "box", `Filed "${doc.title}" in your Box.`, { documentId: doc.id });
    return true;
  } catch (e) {
    run("UPDATE documents SET box_state='failed', box_error=?, claimed_at=NULL WHERE id=?", (e as Error).message.slice(0, 300), doc.id);
    log(user.id, "box", `Couldn't file "${doc.title}" in Box. I'll try again on my next shift.`, { status: "error", documentId: doc.id });
    return false;
  }
}

/** Work a crashed or stopped process left behind goes back in the queue. */
export function recoverStuck(userId: string): number {
  const cutoff = new Date(Date.now() - 10 * 60_000).toISOString();
  run("UPDATE documents SET box_state='failed', claimed_at=NULL WHERE user_id=? AND box_state='uploading' AND claimed_at < ?", userId, cutoff);
  return run(`UPDATE documents SET status = CASE WHEN attempts >= ${MAX_TRIES} THEN 'failed' ELSE 'queued' END, claimed_at=NULL, error='Reading was interrupted.' WHERE user_id=? AND status='processing' AND claimed_at < ?`, userId, cutoff);
}
export const queuedDocs = (userId: string) => all<Doc>("SELECT * FROM documents WHERE user_id=? AND status='queued' ORDER BY created_at LIMIT 10", userId);

/** A correction from the user becomes the stored truth. A null value clears the field. */
export function correctField(user: User, docId: string, key: FieldKey, raw: string | null) {
  const doc = mustDoc(user.id, docId);
  if (doc.status !== "ready") throw new UserError("I'm still reading this one. Try again in a moment.", 409);
  const value = raw === null || raw.trim() === "" ? null : normalise(key, raw);
  if (raw?.trim() && value === null) throw new UserError(`That doesn't look like a valid ${FIELD_LABELS[key]}.`);
  tx(() => {
    const old = fieldsOf(docId)[key];
    run(`INSERT INTO document_fields(document_id,key,value,status,source,confidence,evidence,note,updated_at) VALUES (?,?,?,'confirmed','user',NULL,?,NULL,?)
      ON CONFLICT(document_id,key) DO UPDATE SET value=excluded.value, status='confirmed', source='user', note=NULL, updated_at=excluded.updated_at`, docId, key, value, old?.evidence ?? null, now());
    run("INSERT INTO field_history(document_id,key,old_value,new_value,changed_by,at) VALUES (?,?,?,?,'user',?)", docId, key, old?.value ?? null, value, now());
    log(user.id, "corrected", old?.value === value ? `You confirmed the ${FIELD_LABELS[key]} on "${doc.title}".` : `You ${value === null ? "cleared" : "updated"} the ${FIELD_LABELS[key]} on "${doc.title}".`, { documentId: docId });
    reindex(doc);
    settle(doc);
  });
}

export function removeDocument(user: User, id: string) {
  const doc = mustDoc(user.id, id), relatives = linkedDocs(id);
  tx(() => {
    run("DELETE FROM document_search WHERE document_id = ?", id);
    run("DELETE FROM documents WHERE id = ?", id);
    log(user.id, "deleted", `Deleted "${doc.title}" and its deadlines${doc.box_state === "stored" || doc.source === "box" ? ". The copy in your Box is untouched" : ""}.`);
    for (const r of relatives) syncDeadlines(r);
  });
  deleteFile(doc.file);
}

/** Turns free text into a safe full-text query. */
export const ftsQuery = (q: string, join = " ") => (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 12).map((w) => `"${w}"*`).join(join);
export function searchDocs(userId: string, q: string, type?: string, limit = 200): Doc[] {
  const filter = type ? " AND d.doc_type = ?" : "", extra = type ? [type] : [];
  const m = ftsQuery(q);
  if (!m) return all<Doc>(`SELECT d.* FROM documents d WHERE d.user_id = ?${filter} ORDER BY d.created_at DESC LIMIT ?`, userId, ...extra, limit);
  const find = (match: string) => all<Doc>(`SELECT d.* FROM document_search s JOIN documents d ON d.id = s.document_id WHERE document_search MATCH ? AND s.user_id = ? AND d.user_id = ?${filter} ORDER BY bm25(document_search) LIMIT ?`, match, userId, userId, ...extra, limit);
  const strict = find(m);
  return strict.length ? strict : find(ftsQuery(q, " OR "));
}
