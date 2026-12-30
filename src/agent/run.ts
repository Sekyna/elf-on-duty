/**
 * The Elf's shift. A Sprites Automation starts this on a schedule, waking the Sprite if it is asleep.
 * It needs no browser and no web service: everything it knows is on disk.
 */
import { all, closeDb, run } from "../db.ts";
import { config } from "../config.ts";
import { prefsOf, shift, type Trigger } from "./cycle.ts";
import { beat, justSlept } from "./heartbeat.ts";
import { ensureSchedule, isDue, slots } from "../schedule.ts";
import { cleanUpDemos } from "../demo.ts";
import type { User } from "../types.ts";

const i = process.argv.indexOf("--trigger");
const trigger: Trigger = process.argv[i + 1] === "schedule" ? "schedule" : "manual";
const slept = justSlept();
beat();
const started = Date.now();

cleanUpDemos();
run("DELETE FROM sessions WHERE expires_at < ?", new Date().toISOString());
const schedule = await ensureSchedule();
let failed = 0, count = 0;
// The owner comes first, then people with accounts, whoever has waited longest. Demo workspaces get what is left of the shift.
for (const u of all<User>("SELECT * FROM users ORDER BY kind = 'owner' DESC, kind = 'member' DESC, COALESCE((SELECT MAX(started_at) FROM agent_runs WHERE user_id = users.id AND trigger = 'schedule'), '')")) {
  if (Date.now() - started > (u.kind === "demo" ? 4 : 7) * 60_000) break;
  const p = prefsOf(u.id);
  if (trigger === "schedule" && !isDue(u, p)) continue;
  const r = await shift(u.id, trigger, slept, schedule ? slots(p, u.timezone).next.toISOString() : null);
  if (r) count++;
  if (r?.status === "failed") failed++;
}
console.log(JSON.stringify({ at: new Date().toISOString(), trigger, slept, workspaces: count, failed, ms: Date.now() - started, next: schedule?.next ?? null, onSprite: config.onSprite }));
beat();
closeDb();
process.exit(failed ? 1 : 0);
