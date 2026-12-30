import { all, get, newId, now, run, tx } from "./db.ts";
import { config } from "./config.ts";
import { log } from "./activity.ts";
import { keepTotals } from "./allowance.ts";
import { addDays, formatDate, today } from "./dates.ts";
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
    sampleCase(user, docs);
  });
  return user;
}

/** Shows what following a claim looks like. Everything in it is made up, and every screen that shows it says so. */
function sampleCase(user: User, docs: Doc[]) {
  const day = today(user.timezone), by = (name: string) => docs.find((d) => d.original_name === name)!, at = (ago: number, time: string) => `${addDays(day, -ago)}T${time}:00.000Z`, due = addDays(day, 4), nice = (d: string) => formatDate(d).replace(/^\w+, /, "");
  const id = newId(), deadline = newId(), to = "care@halcyon.example", papers = JSON.stringify([by("television-warranty.pdf").id, by("television-receipt.pdf").id]), first = "Warranty claim: Halcyon Vista 55 (HV55-3381-KD)", quote = `send us a photo of the screen by ${nice(due)}`;
  run("INSERT INTO deadlines(id,user_id,document_id,type,title,due_date,basis,explanation,created_at,updated_at) VALUES (?,?,NULL,'custom','Answer Halcyon Home: a photo of the screen',?,'stated',?,?,?)", deadline, user.id, due, `Sample case. Their email says "${quote}".`, now(), now());
  run("INSERT INTO cases(id,user_id,title,kind,company,email,status,document_ids,deadline_id,started_at,follow_ups,simulated,updated_at) VALUES (?,?,'Warranty claim: Halcyon Vista 55 television','warranty_claim','Halcyon Home',?,'your_turn',?,?,?,1,1,?)", id, user.id, to, papers, deadline, at(9, "10:12"), now());
  const event = (kind: string, subject: string, body: string, when: string, extra: { verdict?: string; summary?: string; asks?: string[] } = {}) =>
    run("INSERT INTO case_events(id,case_id,kind,address,subject,body,state,verdict,summary,asks,at) VALUES (?,?,?,?,?,?,'done',?,?,?,?)", newId(), id, kind, to, subject, body, extra.verdict ?? null, extra.summary ?? null, JSON.stringify(extra.asks ?? []), when);
  event("sent", first, "Hello,\n\nMy Halcyon Vista 55 television, serial number HV55-3381-KD, has a dark band down the left side of the screen. It is within its 24-month warranty. The receipt and warranty certificate are attached.\n\nPlease let me know how to arrange a repair.\n\nKind regards,\n[your name]", at(9, "10:12"));
  event("sent", `Re: ${first}`, `Hello,\n\nI wrote to you on ${nice(addDays(day, -9))} about my Halcyon Vista 55 television (serial number HV55-3381-KD) and haven't had a reply yet.\n\nCould you let me know what happens next?\n\nKind regards,\n[your name]`, at(4, "08:30"));
  event("reply", `Re: ${first}`, `Hello,\n\nSorry for the delay. Panel faults are covered. So that we can book an engineer, please ${quote}, and tell us which weekday suits you.\n\nHalcyon Home Service Centre`, at(1, "14:05"),
    { verdict: "needs_info", summary: "Halcyon says the fault is covered and wants to book an engineer. They need a photo of the screen and a weekday that suits you.", asks: ["A photo of the screen", "Which weekday suits you"] });
  run("INSERT INTO actions(id,user_id,kind,status,to_email,subject,body,document_ids,case_id,created_at,updated_at) VALUES (?,?,'case_reply','awaiting_approval',?,?,?,'[]',?,?,?)", newId(), user.id, to, `Re: ${first}`,
    "Hello,\n\nThank you for confirming that the fault is covered. The photo of the screen is attached [attach the photo].\n\nThe best weekday for an engineer's visit is [choose a weekday].\n\nKind regards,\n[your name]", id, now(), now());
  const bill = docs.find((d) => d.original_name.startsWith("lumen-electricity"))!, done = newId(), billing = "billing@lumen-energy.example", query = "Late charge on account LE-4471-0926";
  run("INSERT INTO cases(id,user_id,title,kind,company,email,status,document_ids,started_at,outcome,amount,currency,simulated,updated_at) VALUES (?,?,'Bill query: Lumen late charge','bill_query','Lumen Energy',?,'settled',?,?,'refunded','12','GBP',1,?)", done, user.id, billing, JSON.stringify([bill.id]), at(24, "09:20"), at(21, "16:40"));
  const past = (kind: string, body: string, when: string, verdict: string | null = null, summary: string | null = null) => run("INSERT INTO case_events(id,case_id,kind,address,subject,body,state,verdict,summary,at) VALUES (?,?,?,?,?,?,'done',?,?,?)", newId(), done, kind, billing, kind === "sent" ? query : `Re: ${query}`, body, verdict, summary, when);
  past("sent", "Hello,\n\nMy bill for account LE-4471-0926 was paid on time, but a GBP 12.00 late charge was added. Please could you remove it?\n\nKind regards,\nSam Sample", at(24, "09:20"));
  past("reply", "Hello,\n\nYou're right, and we're sorry. We have refunded the GBP 12.00 late charge to your bank account.\n\nLumen Energy", at(22, "11:05"), "accepted", "Lumen agreed the late charge was a mistake and refunded GBP 12.00.");
  const plan = by("streaming-subscription.pdf"), owed = newId(), pay = newId(), help = "help@marlow.example", twice = "Charged twice for Marlow Annual", pays = addDays(day, 9), words = `refund the second GBP 95.00 payment by ${nice(pays)}`;
  run("INSERT INTO deadlines(id,user_id,document_id,type,title,due_date,basis,explanation,created_at,updated_at) VALUES (?,?,NULL,'custom','GBP 95.00 from Marlow',?,'stated',?,?,?)", pay, user.id, pays, `Sample case. Their email says "${words}". Once it has arrived, close the case. If it hasn't, write to them from the case.`, now(), now());
  run("INSERT INTO cases(id,user_id,title,kind,company,email,status,document_ids,promise_id,started_at,next_check,offer_amount,offer_currency,simulated,updated_at) VALUES (?,?,'Bill query: Marlow charged twice','bill_query','Marlow',?,'waiting',?,?,?,?,'95.00','GBP',1,?)", owed, user.id, help, JSON.stringify([plan.id]), pay, at(3, "11:30"), addDays(pays, 1), now());
  const marlow = (kind: string, body: string, when: string, verdict: string | null = null, summary: string | null = null) => run("INSERT INTO case_events(id,case_id,kind,address,subject,body,state,verdict,summary,at) VALUES (?,?,?,?,?,?,'done',?,?,?)", newId(), owed, kind, help, kind === "sent" ? twice : `Re: ${twice}`, body, verdict, summary, when);
  marlow("sent", "Hello,\n\nI was charged GBP 95.00 twice for my Marlow Annual plan. Please could you refund the second payment?\n\nKind regards,\nSam Sample", at(3, "11:30"));
  marlow("reply", `Hello,\n\nSorry about that. We will ${words}.\n\nMarlow Media`, at(1, "09:45"), "accepted", `Marlow agreed you were charged twice and will refund GBP 95.00 by ${nice(pays)}.`);
  run("INSERT INTO memories(id,user_id,text,created_at) VALUES (?,?,?,?)", newId(), user.id, "Sample: weekday mornings suit me best for deliveries and repairs.", now());
  log(user.id, "case", "Added three sample cases, with Halcyon Home, Marlow and Lumen Energy. They're simulations: no emails were sent or received.");
}

export function cleanUpDemos() {
  const cutoff = new Date(Date.now() - config.demo.ttlDays * 86_400_000).toISOString();
  for (const u of all<User>("SELECT * FROM users WHERE kind='demo' AND COALESCE(last_seen_at, created_at) < ?", cutoff)) removeUser(u.id);
  // Accounts whose email address was never confirmed don't stay for ever.
  for (const u of all<User>("SELECT * FROM users WHERE kind='member' AND recovery_email IS NULL AND COALESCE(last_seen_at, created_at) < ?", new Date(Date.now() - config.member.unconfirmedDays * 86_400_000).toISOString())) removeUser(u.id);
}
export function removeUser(id: string) {
  const files = all<Doc>("SELECT * FROM documents WHERE user_id = ?", id);
  tx(() => {
    keepTotals(get<User>("SELECT * FROM users WHERE id = ?", id)!);
    // Mail already taken in stays marked, so it isn't shown to the owner as something new.
    run("UPDATE mail_seen SET case_id = NULL, user_id = (SELECT id FROM users WHERE kind = 'owner') WHERE user_id = ? AND EXISTS (SELECT 1 FROM users WHERE kind = 'owner')", id);
    run("DELETE FROM meta WHERE key = ?", `lock:${id}`);
    run("DELETE FROM document_search WHERE user_id = ?", id); run("DELETE FROM users WHERE id = ?", id);
  });
  files.forEach((d) => deleteFile(d.file));
}
