import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { config } from "./config.ts";
import { all, get } from "./db.ts";
import { localTimeToUtc } from "./dates.ts";
import type { Prefs, User } from "./types.ts";

const exec = promisify(execFile);
const spriteEnv = async (...args: string[]) =>
  (await exec("sprite-env", args, { timeout: 20_000, env: { ...process.env, PATH: `/.sprite/bin:/.fly/bin:${process.env.PATH}` } })).stdout;

export interface Automation { cron: string | null; enabled: boolean; next: string | null; last: string | null; lastError: string | null }

export function cronFor(p: Pick<Prefs, "schedule" | "schedule_hour" | "schedule_minute">, timezone: string, at = new Date()): string {
  const t = localTimeToUtc(p.schedule_hour, p.schedule_minute, timezone, at);
  switch (p.schedule) {
    case "quarter": return "*/15 * * * *";
    case "six_hours": return `${t.minute} ${[0, 6, 12, 18].map((h) => (t.hour + h) % 24).sort((a, b) => a - b).join(",")} * * *`;
    case "daily": return `${t.minute} ${t.hour} * * *`;
    default: return "0 * * * *";
  }
}

type Times = Pick<Prefs, "schedule" | "schedule_hour" | "schedule_minute">;
/** The latest and the next time one person's check is due. */
export function slots(p: Times, timezone: string, at = new Date()): { last: Date; next: Date } {
  const step = { quarter: 900_000, hourly: 3_600_000 }[p.schedule as string];
  if (step) { const last = Math.floor(at.getTime() / step) * step; return { last: new Date(last), next: new Date(last + step) }; }
  const [minute, hours] = cronFor(p, timezone, at).split(" ") as [string, string], times: number[] = [];
  for (const d of [-1, 0, 1]) for (const h of hours.split(",")) times.push(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + d, Number(h), Number(minute)));
  times.sort((a, b) => a - b);
  return { last: new Date(times.filter((t) => t <= at.getTime()).at(-1)!), next: new Date(times.find((t) => t > at.getTime())!) };
}
/** One automation wakes the Sprite for everybody, so each person's own times are checked here. Half a minute's grace, in case it fires early. */
export function isDue(user: User, p: Prefs, at = new Date()): boolean {
  return !p.schedule_paused && !get("SELECT 1 FROM agent_runs WHERE user_id=? AND trigger='schedule' AND started_at >= ?", user.id, slots(p, user.timezone, new Date(at.getTime() + 30_000)).last.toISOString());
}
/** The fewest wake-ups that cover everybody's times. Someone who isn't due is skipped (see isDue). */
export function wakePlan(at = new Date()): { cron: string; paused: boolean } {
  const people = all<Prefs & { timezone: string; kind: string }>("SELECT p.*, u.timezone, u.kind FROM users u JOIN preferences p ON p.user_id = u.id WHERE u.kind <> 'demo' ORDER BY u.kind = 'owner' DESC"), awake = people.filter((p) => !p.schedule_paused);
  if (!awake.length) return { cron: people[0] ? cronFor(people[0], people[0].timezone, at) : "0 * * * *", paused: !!people.length };
  const crons = [...new Set(awake.map((p) => cronFor(p, p.timezone, at)))];
  if (crons.length === 1 || crons.includes("*/15 * * * *")) return { cron: crons.length === 1 ? crons[0]! : "*/15 * * * *", paused: false };
  const part = (i: number) => { const all = crons.map((c) => c.split(" ")[i]!); return all.includes("*") ? "*" : [...new Set(all.flatMap((x) => x.split(",").map(Number)))].sort((a, b) => a - b).join(","); };
  return { cron: `${part(0)} ${part(1)} * * *`, paused: false };
}

export async function readAutomation(): Promise<Automation | null> {
  if (!config.onSprite) return null;
  try {
    const j = JSON.parse(await spriteEnv("automation", "get", config.automationName));
    const a = j.data ?? j.automation ?? j;
    return { cron: a.when?.expression ?? null, enabled: a.enabled !== false, next: a.next_run_at ?? null, last: a.last_triggered_at ?? null, lastError: a.last_error ?? null };
  } catch { return null; }
}

/** Makes the Sprites automation match everybody's preferences. The platform, not this process, holds the clock. */
export async function ensureSchedule(): Promise<Automation | null> {
  if (!config.onSprite) return null;
  const { cron, paused } = wakePlan();
  try {
    let cur = await readAutomation();
    if (!cur || cur.cron !== cron) {
      await spriteEnv("automation", cur ? "update" : "create", config.automationName, "--cron", cron, "--exec", "--timeout", "600", "--after", "sleep_if_woken",
        "--", "/bin/bash", "-lc", `cd '${config.root}' && ELF_DATA_DIR='${path.resolve(config.dataDir)}' exec node src/agent/run.ts --trigger schedule >> '${config.dataDir}/agent.log' 2>&1`);
      cur = await readAutomation();
    }
    if (cur && cur.enabled === paused) {
      await spriteEnv("automation", paused ? "pause" : "resume", config.automationName);
      cur = await readAutomation();
    }
    return cur;
  } catch (e) {
    console.error("schedule update failed:", (e as Error).message);
    return readAutomation();
  }
}

/** Background work doesn't hold a Sprite awake, so ask for time explicitly. Lets you upload, then close the tab. */
export async function keepAwake(seconds: number) {
  if (config.onSprite) await spriteEnv("keep-awake", "--for", `${seconds}s`).catch((e) => console.error("keep-awake failed:", e.message));
}
