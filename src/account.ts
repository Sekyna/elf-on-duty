import { get, getMeta, now, run, setMeta, tx } from "./db.ts";
import { checkPassphrase, hashPassphrase, limited, randomToken, sha } from "./auth.ts";
import { mailReady, sendMail } from "./connectors/agentmail.ts";
import { log } from "./activity.ts";
import { config } from "./config.ts";
import { UserError } from "./storage.ts";
import type { User } from "./types.ts";

/** Username, password and recovery email. Only one-way hashes of passwords and links are stored. */
const CONFIRM_HOURS = 24, RESET_MINUTES = 30;
type Kind = "confirm" | "reset";
interface Token { user_id: string; email: string }

function newToken(userId: string, kind: Kind, email: string): string {
  const t = randomToken(), life = kind === "reset" ? RESET_MINUTES * 60_000 : CONFIRM_HOURS * 3_600_000;
  tx(() => {
    run("DELETE FROM account_tokens WHERE (user_id=? AND kind=?) OR expires_at < ?", userId, kind, now()); // only the newest link works
    run("INSERT INTO account_tokens(token_hash,user_id,kind,email,expires_at) VALUES (?,?,?,?,?)", sha(t), userId, kind, email, new Date(Date.now() + life).toISOString());
  });
  return t;
}
const find = (t: string, kind: Kind) => get<Token>("SELECT user_id, email FROM account_tokens WHERE token_hash=? AND kind=? AND expires_at > ?", sha(t), kind, now());
/** Uses a link up. Of two simultaneous tries, only one gets it. */
const claim = (t: string, kind: Kind) => get<Token>("DELETE FROM account_tokens WHERE token_hash=? AND kind=? AND expires_at > ? RETURNING user_id, email", sha(t), kind, now());

/** Links use the configured public address, or the address the owner was signed in at, never one taken from an anonymous request, which could be forged. */
const link = (page: string, token: string) => `${config.publicUrl ?? getMeta("account_origin")}/${page}#${token}`;
const tell = (to: string, subject: string, lines: string[]) => sendMail({ to, subject, text: [...lines, "", "Your Elf"].join("\n") });
const quietly = (p: Promise<unknown>) => void p.catch((e) => console.error("account email failed:", (e as Error).message));

export const needsUsername = () => !get("SELECT 1 FROM users WHERE kind='owner' AND username IS NULL");
export function accountView(user: User) {
  const pending = get<{ email: string }>("SELECT email FROM account_tokens WHERE user_id=? AND kind='confirm' AND expires_at > ?", user.id, now());
  return { username: user.username, recovery_email: user.recovery_email, pending: pending?.email ?? null };
}

/** Until the owner has picked a username, the password alone signs them in. */
export async function checkLogin(username: string, password: string): Promise<User> {
  const u = get<User>("SELECT * FROM users WHERE kind='owner' AND (username IS NULL OR username=? COLLATE NOCASE)", username.trim());
  if (!(await checkPassphrase(password, u?.passphrase_hash ?? null))) throw new UserError(needsUsername() ? "That username or password isn't right." : "That password isn't right.", 401);
  return u!;
}

export async function saveAccount(user: User, b: { current: string; username: string; password?: string | undefined; recovery_email: string }, origin: string, keepSession: string | undefined): Promise<{ confirm: boolean }> {
  if (user.kind !== "owner") throw new UserError("Demo workspaces don't have an account.", 403);
  if (limited("account", 8, 600_000)) throw new UserError("Too many tries. Wait ten minutes and try again.", 429);
  if (!(await checkPassphrase(b.current, user.passphrase_hash))) throw new UserError("Your current password isn't right.", 403);
  if (get("SELECT 1 FROM users WHERE username=? COLLATE NOCASE AND id<>?", b.username, user.id)) throw new UserError("That username is taken.", 409);
  if (b.recovery_email && get("SELECT 1 FROM users WHERE recovery_email=? COLLATE NOCASE AND id<>?", b.recovery_email, user.id)) throw new UserError("That recovery email is already in use.", 409);
  const hash = b.password ? await hashPassphrase(b.password) : null, old = user.recovery_email, confirm = !!b.recovery_email && b.recovery_email.toLowerCase() !== old?.toLowerCase();
  if (confirm) {
    if (!(await mailReady())) throw new UserError("The email connector isn't connected, so I can't confirm a recovery email. Nothing was changed.", 503);
    setMeta("account_origin", origin);
    const t = newToken(user.id, "confirm", b.recovery_email);
    try {
      await tell(b.recovery_email, "Confirm your recovery email", [`Hello ${user.name},`, "", "Open this link to use this address if you ever forget your Elf on Duty password:", "", link("confirm", t), "", `It works once, for ${CONFIRM_HOURS} hours. If you didn't ask for this, ignore this email.`]);
    } catch (e) { run("DELETE FROM account_tokens WHERE user_id=? AND kind='confirm'", user.id); throw e; }
  }
  tx(() => {
    run("UPDATE users SET username=? WHERE id=?", b.username, user.id);
    if (hash) {
      run("UPDATE users SET passphrase_hash=? WHERE id=?", hash, user.id);
      run("DELETE FROM sessions WHERE user_id=? AND token_hash<>?", user.id, keepSession ? sha(keepSession) : "");
      run("DELETE FROM account_tokens WHERE user_id=? AND kind='reset'", user.id);
    }
    if (!b.recovery_email) { run("UPDATE users SET recovery_email=NULL WHERE id=?", user.id); run("DELETE FROM account_tokens WHERE user_id=?", user.id); }
  });
  if (old && (hash || confirm || !b.recovery_email)) quietly(tell(old, "Your Elf on Duty account was changed", [`Hello ${user.name},`, "", `${hash ? "Your password was changed." : confirm ? "Someone signed in to your account asked to change its recovery email." : "This address was removed as your recovery email."}`, "", "If this wasn't you, reset your password from the sign-in page straight away."]));
  log(user.id, "corrected", "You updated your account.");
  return { confirm };
}

export function confirmRecovery(token: string) {
  const ok = tx(() => {
    const t = claim(token, "confirm");
    if (!t || get("SELECT 1 FROM users WHERE recovery_email=? COLLATE NOCASE AND id<>?", t.email, t.user_id)) return false;
    run("DELETE FROM account_tokens WHERE user_id=? AND kind='reset'", t.user_id); // links sent to the old address stop working
    return run("UPDATE users SET recovery_email=? WHERE id=?", t.email, t.user_id) > 0;
  });
  if (!ok) throw new UserError("This link has expired or was already used. Send a new one from Settings.", 403);
}

/** Never says whether an account exists. The answer is the same, and just as quick, either way. */
export function forgot(who: string) {
  const u = get<User>("SELECT * FROM users WHERE kind='owner' AND recovery_email IS NOT NULL AND (username=? COLLATE NOCASE OR recovery_email=? COLLATE NOCASE)", who.trim(), who.trim());
  if (!u || limited(`forgot:${u.id}`, 3, 3_600_000)) return;
  quietly((async () => tell(u.recovery_email!, "Reset your Elf on Duty password", [`Hello ${u.name},`, "", `Your username is ${u.username}. Open this link to choose a new password:`, "", link("reset", newToken(u.id, "reset", u.recovery_email!)), "", `It works once, for ${RESET_MINUTES} minutes. If you didn't ask for this, ignore this email: your password stays the same.`]))());
}

export async function resetPassword(token: string, password: string): Promise<User> {
  const gone = () => new UserError("This link has expired or was already used. Ask for a new one.", 403);
  if (!find(token, "reset")) throw gone();
  const hash = await hashPassphrase(password), user = tx(() => {
    const t = claim(token, "reset");
    if (!t) return;
    run("UPDATE users SET passphrase_hash=? WHERE id=?", hash, t.user_id);
    run("DELETE FROM sessions WHERE user_id=?", t.user_id);
    return get<User>("SELECT * FROM users WHERE id=?", t.user_id);
  });
  if (!user) throw gone();
  log(user.id, "corrected", "Your password was reset with a link sent to your recovery email.", { status: "attention" });
  if (user.recovery_email) quietly(tell(user.recovery_email, "Your Elf on Duty password was changed", [`Hello ${user.name},`, "", "Your password was just reset, and every other device was signed out.", "", "If this wasn't you, reset it again from the sign-in page straight away."]));
  return user;
}
