import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { config } from "./config.ts";
import { get } from "./db.ts";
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

export async function readAutomation(): Promise<Automation | null> {
  if (!config.onSprite) return null;
  try {
    const j = JSON.parse(await spriteEnv("automation", "get", config.automationName));
    const a = j.data ?? j.automation ?? j;
    return { cron: a.when?.expression ?? null, enabled: a.enabled !== false, next: a.next_run_at ?? null, last: a.last_triggered_at ?? null, lastError: a.last_error ?? null };
  } catch { return null; }
}

/** Makes the Sprites automation match the owner's preferences. The platform, not this process, holds the clock. */
export async function ensureSchedule(): Promise<Automation | null> {
  if (!config.onSprite) return null;
  const owner = get<User>("SELECT * FROM users WHERE kind = 'owner'");
  const prefs = owner && get<Prefs>("SELECT * FROM preferences WHERE user_id = ?", owner.id);
  const cron = cronFor(prefs ?? { schedule: "hourly", schedule_hour: 8, schedule_minute: 0 }, owner?.timezone ?? "UTC");
  const paused = !!prefs?.schedule_paused;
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
