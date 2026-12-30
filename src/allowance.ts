import { config } from "./config.ts";
import { get, run, tx } from "./db.ts";
import { UserError } from "./storage.ts";
import type { User } from "./types.ts";

/** What people use of the free services in a day (UTC). The owner is never limited here. Everyone else shares a part of it. */
const TABLE = { calls: "ai_usage", requests: "ai_usage", neurons: "ai_usage", seconds: "voice_usage", chars: "voice_usage", mails: "mail_usage", letters: "mail_usage" } as const;
export type Meter = keyof typeof TABLE;
export const utcDay = () => new Date().toISOString().slice(0, 10);

const sum = (m: Meter, where = "1=1", ...a: string[]) => get<{ n: number }>(`SELECT COALESCE(SUM(${m}),0) AS n FROM ${TABLE[m]} JOIN users ON users.id = user_id WHERE day = ? AND ${where}`, utcDay(), ...a)!.n;
/** Used today by people whose accounts are gone. Without this, deleting an account would hand back its share. */
const gone = (m: Meter) => get<{ n: number }>("SELECT n FROM spent WHERE day = ? AND what = ?", utcDay(), m)?.n ?? 0;
export const usedBy = (user: User, m: Meter) => sum(m, "user_id = ?", user.id);
export const usedByGuests = (m: Meter) => sum(m, "kind <> 'owner'") + gone(m);
export const usedByAll = (m: Meter) => sum(m) + gone(m);
export const count = (user: User, m: Meter, n: number) => run(`INSERT INTO ${TABLE[m]}(user_id, day, ${m}) VALUES (?,?,?) ON CONFLICT(user_id, day) DO UPDATE SET ${m} = MAX(0, ${m} + excluded.${m})`, user.id, utcDay(), n);

export function keepTotals(user: User) {
  if (user.kind === "owner") return;
  for (const m of Object.keys(TABLE) as Meter[]) {
    const n = usedBy(user, m);
    if (n) run("INSERT INTO spent(day, what, n) VALUES (?,?,?) ON CONFLICT(day, what) DO UPDATE SET n = n + excluded.n", utcDay(), m, n);
  }
}

/** Counted before sending, so requests sent together can't get past the limit. `letter` is an email to a company. */
export function reserveMail(user: User, letter = false) {
  if (user.kind === "owner") return;
  const l = config.member;
  tx(() => {
    if (letter && (usedBy(user, "letters") >= l.lettersEach || usedByGuests("letters") >= l.lettersAll)) throw new UserError(`${usedBy(user, "letters") >= l.lettersEach ? `You can send ${l.lettersEach} emails to companies a day` : "Everyone's shared limit for emails to companies is used up for today"}. It starts again at midnight UTC. You can also open this draft in your own email app.`, 429);
    if (usedBy(user, "mails") >= l.mailsEach || usedByGuests("mails") >= l.mailsAll) throw new UserError("Today's limit for emails from this app has been reached. It starts again at midnight UTC.", 429);
    count(user, "mails", 1);
    if (letter) count(user, "letters", 1);
  });
}
