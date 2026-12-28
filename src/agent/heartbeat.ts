import fs from "node:fs";
import path from "node:path";
import { config } from "../config.ts";
import { db, get, run } from "../db.ts";

/**
 * How the Elf knows it was asleep. The web service touches a file every few seconds; when the Sprite suspends,
 * the touching stops. A gap on waking is direct evidence of sleep, so "woke after 3 hours" is measured, not assumed.
 */
const file = () => path.join(config.dataDir, "heartbeat");
const BEAT = 5_000, GAP = 25_000;
const last = () => { try { return Number(fs.readFileSync(file(), "utf8")) || null; } catch { return null; } };

/** Also called by each scheduled shift: a brief wake-up can end before the web service gets to beat. */
export function beat() {
  const prev = last(), t = Date.now();
  if (prev && t - prev > GAP) {
    const from = new Date(prev).toISOString();
    // The web service and a shift can both notice the same gap.
    run("INSERT INTO sleep_periods(started_at, ended_at) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM sleep_periods WHERE started_at = ?)", from, new Date(t).toISOString(), from);
  }
  fs.writeFileSync(file(), String(t));
}
export function startHeartbeat() { db(); beat(); setInterval(beat, BEAT).unref(); }

/** Seconds asleep before this moment, or null if the Sprite was already awake. */
export function justSlept(): number | null {
  const prev = last();
  if (prev && Date.now() - prev > GAP) return Math.round((Date.now() - prev) / 1000);
  const p = get<{ started_at: string; ended_at: string }>("SELECT * FROM sleep_periods ORDER BY id DESC LIMIT 1");
  return p && Date.now() - Date.parse(p.ended_at) < 60_000 ? Math.round((Date.parse(p.ended_at) - Date.parse(p.started_at)) / 1000) : null;
}
