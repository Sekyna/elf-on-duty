import { get, getMeta, now, run, setMeta, tx } from "./db.ts";
import { checkPassphrase, hashPassphrase, limited, randomToken, sha } from "./auth.ts";
import { mailReady, sendMail } from "./connectors/agentmail.ts";
import { log } from "./activity.ts";
import { config } from "./config.ts";
import { count, reserveMail } from "./allowance.ts";
import { createUser, removeUser } from "./demo.ts";
import { UserError } from "./storage.ts";
import type { User } from "./types.ts";

/** Accounts: signing up, signing in, password and recovery email. Only one-way hashes of passwords and links are stored. */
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
/** Account notices to a confirmed address. They count towards the day's emails, but are never held back. */
const notify = (user: User, to: string, subject: string, lines: string[]) => { if (user.kind !== "owner") count(user, "mails", 1); return tell(to, subject, lines); };
const quietly = (p: Promise<unknown>) => void p.catch((e) => console.error("account email failed:", (e as Error).message));

export const signupsOpen = () => config.signups && !!get("SELECT 1 FROM users WHERE kind='owner' AND username IS NOT NULL");
const taken = (name: string, but = "") => !!get("SELECT 1 FROM users WHERE username=? COLLATE NOCASE AND id<>?", name, but);

/**
 * Emails a link that proves the address is theirs. If someone else already uses it, the page can't tell: only the person who reads that inbox finds out.
 * The email never repeats a name someone typed, so it can't be used to send a stranger a message.
 */
export async function startConfirm(user: User, email: string) {
  if (limited(`confirm:${user.id}`, 5, 3_600_000) || limited(`confirm:${email.toLowerCase()}`, 4, 86_400_000)) throw new UserError("That's enough confirmation emails for now. Please try again later.", 429);
  if (!(await mailReady())) throw new UserError("The email connector isn't connected, so I can't confirm an email address. Nothing was changed.", 503);
  if (!config.publicUrl && !getMeta("account_origin")) throw new UserError("Confirmation emails aren't set up yet.", 503);
  reserveMail(user);
  const t = newToken(user.id, "confirm", email);
  try {
    if (get("SELECT 1 FROM users WHERE recovery_email=? COLLATE NOCASE AND id<>?", email, user.id)) await tell(email, "You already have an Elf on Duty account", ["Hello,", "", "Someone just tried to use this address for another Elf on Duty account. You already have one, so nothing was changed.", "", "If it was you, sign in to the account you have. If you've forgotten the password, choose Forgot password on the sign-in page."]);
    else await tell(email, "Confirm your email address", ["Hello,", "", "Open this link to confirm this address for your Elf on Duty account. Password reset links will go here, and reminders if you turn them on.", "", link("confirm", t), "", `It works once, for ${CONFIRM_HOURS} hours. If you didn't ask for this, ignore this email.`]);
  } catch (e) { run("DELETE FROM account_tokens WHERE user_id=? AND kind='confirm'", user.id); throw e; }
}

export async function signUp(b: { name: string; username: string; email: string; password: string; timezone: string }): Promise<User> {
  if (!signupsOpen()) throw new UserError("Sign-ups aren't open right now.", 403);
  if (limited("signup", 40, 3_600_000)) throw new UserError("A lot of people are signing up. Please try again in a little while.", 429);
  if (get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE kind='member'")!.n >= config.member.max) throw new UserError("There's no room for new accounts right now. You can still try the demo.", 503);
  const inUse = () => new UserError("That username is taken.", 409);
  if (taken(b.username)) throw inUse();
  const hash = await hashPassphrase(b.password), user = tx(() => {
    if (taken(b.username)) throw inUse();
    const u = createUser("member", b.name, b.timezone, hash);
    run("UPDATE users SET username=? WHERE id=?", b.username, u.id);
    return get<User>("SELECT * FROM users WHERE id=?", u.id)!;
  });
  // The account works without this. The page asks again until an address is confirmed.
  await startConfirm(user, b.email).catch((e) => console.error("sign-up email failed:", (e as Error).message));
  return user;
}

export async function deleteAccount(user: User, password: string) {
  if (user.kind !== "member") throw new UserError("Only an account someone signed up for can be deleted here.", 403);
  if (limited(`account:${user.id}`, 8, 600_000)) throw new UserError("Too many tries. Wait ten minutes and try again.", 429);
  if (!(await checkPassphrase(password, user.passphrase_hash))) throw new UserError("That password isn't right.", 403);
  removeUser(user.id);
}

export const needsUsername = () => !get("SELECT 1 FROM users WHERE kind='owner' AND username IS NULL");
export function accountView(user: User) {
  const pending = get<{ email: string }>("SELECT email FROM account_tokens WHERE user_id=? AND kind='confirm' AND expires_at > ?", user.id, now());
  return { username: user.username, recovery_email: user.recovery_email, pending: pending?.email ?? null };
}

/** Until the owner has picked a username, the password alone signs them in. Wrong tries are counted for each username, so nobody can lock everyone else out. */
export async function checkLogin(username: string, password: string): Promise<User> {
  if (limited("login", 300, 600_000) || limited(`login:${username.trim().toLowerCase()}`, 10, 600_000)) throw new UserError("Too many tries. Wait ten minutes and try again.", 429);
  const u = get<User>("SELECT * FROM users WHERE kind<>'demo' AND username=? COLLATE NOCASE", username.trim()) ?? get<User>("SELECT * FROM users WHERE kind='owner' AND username IS NULL");
  if (!(await checkPassphrase(password, u?.passphrase_hash ?? null))) throw new UserError(needsUsername() ? "That username or password isn't right." : "That password isn't right.", 401);
  return u!;
}

export async function saveAccount(user: User, b: { current: string; username: string; password?: string | undefined; recovery_email: string }, origin: string, keepSession: string | undefined): Promise<{ confirm: boolean }> {
  if (user.kind === "demo") throw new UserError("Demo workspaces don't have an account.", 403);
  if (user.kind === "member" && !b.recovery_email) throw new UserError("Your account needs an email address, so you can get back in if you forget your password.");
  if (limited(`account:${user.id}`, 8, 600_000)) throw new UserError("Too many tries. Wait ten minutes and try again.", 429);
  if (!(await checkPassphrase(b.current, user.passphrase_hash))) throw new UserError("Your current password isn't right.", 403);
  if (taken(b.username, user.id)) throw new UserError("That username is taken.", 409);
  const hash = b.password ? await hashPassphrase(b.password) : null, old = user.recovery_email, confirm = !!b.recovery_email && b.recovery_email.toLowerCase() !== old?.toLowerCase();
  if (confirm) {
    // Only the owner may set the address used in links. Anyone can make up the one a request says it came from.
    if (user.kind === "owner") setMeta("account_origin", origin);
    await startConfirm(user, b.recovery_email);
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
  if (old && (hash || confirm || !b.recovery_email)) quietly(notify(user, old, "Your Elf on Duty account was changed", [`Hello ${user.name},`, "", `${hash ? "Your password was changed." : confirm ? "Someone signed in to your account asked to change its recovery email." : "This address was removed as your recovery email."}`, "", "If this wasn't you, reset your password from the sign-in page straight away."]));
  log(user.id, "corrected", "You updated your account.");
  return { confirm };
}

export function confirmRecovery(token: string) {
  const ok = tx(() => {
    const t = claim(token, "confirm");
    if (!t || get("SELECT 1 FROM users WHERE recovery_email=? COLLATE NOCASE AND id<>?", t.email, t.user_id)) return false;
    run("DELETE FROM account_tokens WHERE user_id=? AND kind='reset'", t.user_id); // links sent to the old address stop working
    // For people who signed up, reminders go to the address they proved is theirs, and nowhere else.
    run("UPDATE preferences SET email=?, email_enabled=CASE WHEN email IS NULL THEN 1 ELSE email_enabled END WHERE user_id=? AND (SELECT kind FROM users WHERE id=user_id)='member'", t.email, t.user_id);
    return run("UPDATE users SET recovery_email=? WHERE id=?", t.email, t.user_id) > 0;
  });
  if (!ok) throw new UserError("This link has expired or was already used. Send a new one from Settings.", 403);
}

/** Never says whether an account exists. The answer is the same, and just as quick, either way. */
export function forgot(who: string) {
  const u = get<User>("SELECT * FROM users WHERE kind<>'demo' AND recovery_email IS NOT NULL AND (username=? COLLATE NOCASE OR recovery_email=? COLLATE NOCASE)", who.trim(), who.trim());
  if (!u || limited(`forgot:${u.id}`, 3, 3_600_000)) return;
  quietly((async () => notify(u, u.recovery_email!, "Reset your Elf on Duty password", [`Hello ${u.name},`, "", `Your username is ${u.username}. Open this link to choose a new password:`, "", link("reset", newToken(u.id, "reset", u.recovery_email!)), "", `It works once, for ${RESET_MINUTES} minutes. If you didn't ask for this, ignore this email: your password stays the same.`]))());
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
  if (user.recovery_email) quietly(notify(user, user.recovery_email, "Your Elf on Duty password was changed", [`Hello ${user.name},`, "", "Your password was just reset, and every other device was signed out.", "", "If this wasn't you, reset it again from the sign-in page straight away."]));
  return user;
}
