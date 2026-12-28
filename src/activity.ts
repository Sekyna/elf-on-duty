import { AsyncLocalStorage } from "node:async_hooks";
import { now, run } from "./db.ts";

export type ActivityStatus = "ok" | "working" | "attention" | "error";
/** Scoped to one async flow, so an upload handled during a shift is not credited to that shift. */
const runScope = new AsyncLocalStorage<string>();
export const setCurrentRun = (id: string) => runScope.enterWith(id);

/** Records something the Elf actually did. Call it after (or as) the work happens, never in anticipation. */
export function log(userId: string, kind: string, message: string, opts: { status?: ActivityStatus; documentId?: string | null; deadlineId?: string | null } = {}) {
  run("INSERT INTO activity(user_id, run_id, kind, status, message, document_id, deadline_id, created_at) VALUES (?,?,?,?,?,?,?,?)",
    userId, runScope.getStore() || null, kind, opts.status ?? "ok", message, opts.documentId ?? null, opts.deadlineId ?? null, now());
}
