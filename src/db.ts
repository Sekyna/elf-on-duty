import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { config } from "./config.ts";

/** Each entry runs once, in order. Append only: never edit a shipped migration. */
const MIGRATIONS = [
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE users (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('owner','demo')),
    name TEXT NOT NULL, passphrase_hash TEXT, timezone TEXT NOT NULL DEFAULT 'UTC',
    created_at TEXT NOT NULL, last_seen_at TEXT, away_since TEXT,
    briefing TEXT, briefing_hash TEXT, briefing_at TEXT
  );
  CREATE UNIQUE INDEX one_owner ON users(kind) WHERE kind = 'owner';
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL, expires_at TEXT NOT NULL
  );
  CREATE TABLE preferences (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    email TEXT, email_enabled INTEGER NOT NULL DEFAULT 0,
    offsets TEXT NOT NULL DEFAULT '[7,3,1,0]', attach_documents INTEGER NOT NULL DEFAULT 1,
    muted_types TEXT NOT NULL DEFAULT '[]',
    schedule TEXT NOT NULL DEFAULT 'hourly', schedule_hour INTEGER NOT NULL DEFAULT 8,
    schedule_paused INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE documents (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL, original_name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
    sha256 TEXT NOT NULL, file TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('upload','box','sample','demo')),
    status TEXT NOT NULL CHECK (status IN ('queued','processing','ready','failed')),
    error TEXT, attempts INTEGER NOT NULL DEFAULT 0, claimed_at TEXT,
    doc_type TEXT NOT NULL DEFAULT 'other', summary TEXT, body_text TEXT, unclear TEXT NOT NULL DEFAULT '[]',
    box_file_id TEXT, box_state TEXT NOT NULL DEFAULT 'none', box_error TEXT,
    created_at TEXT NOT NULL, processed_at TEXT, UNIQUE (user_id, sha256)
  );
  CREATE INDEX documents_user ON documents(user_id, created_at DESC);
  CREATE TABLE document_fields (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    key TEXT NOT NULL, value TEXT, status TEXT NOT NULL CHECK (status IN ('ok','uncertain','confirmed')),
    source TEXT NOT NULL CHECK (source IN ('ai','user','demo')), confidence TEXT, evidence TEXT, note TEXT,
    updated_at TEXT NOT NULL, PRIMARY KEY (document_id, key)
  );
  CREATE TABLE field_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    key TEXT NOT NULL, old_value TEXT, new_value TEXT, changed_by TEXT NOT NULL, at TEXT NOT NULL
  );
  CREATE TABLE document_links (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    a_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    b_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, reason TEXT NOT NULL, method TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (a_id, b_id)
  );
  CREATE TABLE deadlines (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
    type TEXT NOT NULL, title TEXT NOT NULL, due_date TEXT NOT NULL,
    basis TEXT NOT NULL CHECK (basis IN ('stated','calculated','confirmed','manual')),
    explanation TEXT NOT NULL, needs_confirmation INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','dismissed')),
    completed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX deadline_per_doc ON deadlines(document_id, type) WHERE type != 'custom';
  CREATE INDEX deadlines_due ON deadlines(user_id, status, due_date);
  CREATE TABLE insights (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    dedupe_key TEXT NOT NULL, kind TEXT NOT NULL, severity INTEGER NOT NULL,
    title TEXT NOT NULL, body TEXT NOT NULL, next_step TEXT,
    document_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
    deadline_id TEXT REFERENCES deadlines(id) ON DELETE CASCADE,
    state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','resolved','dismissed')),
    first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, UNIQUE (user_id, dedupe_key)
  );
  CREATE TABLE notifications (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    deadline_id TEXT REFERENCES deadlines(id) ON DELETE CASCADE,
    document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
    dedupe_key TEXT NOT NULL UNIQUE, channel TEXT NOT NULL CHECK (channel IN ('app','email')),
    offset_days INTEGER, subject TEXT NOT NULL, body TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','sending','sent','failed')),
    error TEXT, attempts INTEGER NOT NULL DEFAULT 0, provider_id TEXT,
    created_at TEXT NOT NULL, claimed_at TEXT, sent_at TEXT, read_at TEXT
  );
  CREATE TABLE actions (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('awaiting_approval','sending','sent','failed','cancelled','unknown','done_manually')),
    to_email TEXT, subject TEXT NOT NULL, body TEXT NOT NULL, document_ids TEXT NOT NULL DEFAULT '[]',
    error TEXT, provider_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, approved_at TEXT
  );
  CREATE TABLE agent_runs (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    trigger TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('running','completed','failed','interrupted')),
    slept_seconds INTEGER, started_at TEXT NOT NULL, finished_at TEXT, next_run_at TEXT,
    stats TEXT NOT NULL DEFAULT '{}', error TEXT
  );
  CREATE INDEX runs_user ON agent_runs(user_id, started_at DESC);
  CREATE TABLE activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    run_id TEXT REFERENCES agent_runs(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ok','working','attention','error')),
    message TEXT NOT NULL, document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
    deadline_id TEXT REFERENCES deadlines(id) ON DELETE SET NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX activity_user ON activity(user_id, id DESC);
  CREATE TABLE chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user','assistant')), text TEXT NOT NULL,
    refs TEXT NOT NULL DEFAULT '[]', action_id TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE memories (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    text TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE sleep_periods (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, ended_at TEXT NOT NULL);
  CREATE TABLE box_imports (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, box_file_id TEXT NOT NULL,
    name TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (user_id, box_file_id)
  );
  CREATE TABLE ai_usage (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day));
  CREATE VIRTUAL TABLE document_search USING fts5(document_id UNINDEXED, user_id UNINDEXED, content, tokenize='porter unicode61');
  `,
  `
  CREATE TABLE cases (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL, kind TEXT NOT NULL, company TEXT NOT NULL, email TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('waiting','your_turn','settled','closed')),
    thread_id TEXT, document_ids TEXT NOT NULL DEFAULT '[]', deadline_id TEXT REFERENCES deadlines(id) ON DELETE SET NULL,
    started_at TEXT NOT NULL, next_check TEXT, follow_ups INTEGER NOT NULL DEFAULT 0,
    offer_amount TEXT, offer_currency TEXT, outcome TEXT, amount TEXT, currency TEXT,
    simulated INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
  );
  CREATE INDEX cases_user ON cases(user_id, status);
  CREATE TABLE case_events (
    id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('sent','reply')), message_id TEXT, address TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
    attachments TEXT NOT NULL DEFAULT '[]', known_sender INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL CHECK (state IN ('done','new','failed')), attempts INTEGER NOT NULL DEFAULT 0,
    verdict TEXT, summary TEXT, asks TEXT NOT NULL DEFAULT '[]', at TEXT NOT NULL, UNIQUE (case_id, message_id)
  );
  CREATE TABLE mail_seen (message_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, case_id TEXT, at TEXT NOT NULL);
  ALTER TABLE actions ADD COLUMN case_id TEXT REFERENCES cases(id) ON DELETE CASCADE;
  ALTER TABLE actions ADD COLUMN reply_to_id TEXT;
  `,
  `
  ALTER TABLE users ADD COLUMN username TEXT;
  ALTER TABLE users ADD COLUMN recovery_email TEXT;
  CREATE UNIQUE INDEX users_username ON users(username COLLATE NOCASE);
  CREATE UNIQUE INDEX users_recovery ON users(recovery_email COLLATE NOCASE);
  CREATE TABLE account_tokens (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('confirm','reset')), email TEXT NOT NULL, expires_at TEXT NOT NULL
  );
  `,
  `ALTER TABLE preferences ADD COLUMN schedule_minute INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE cases ADD COLUMN promise_id TEXT REFERENCES deadlines(id) ON DELETE SET NULL;`,
  `ALTER TABLE ai_usage ADD COLUMN requests INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE ai_usage ADD COLUMN neurons REAL NOT NULL DEFAULT 0;
   ALTER TABLE documents ADD COLUMN read_by_backup INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE voice_usage (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, seconds INTEGER NOT NULL DEFAULT 0, chars INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day));`,
  // Lets people sign up. SQLite can't change a CHECK, so the table is rebuilt. Foreign keys are off while migrations run, so nothing is deleted with the old table.
  `CREATE TABLE users_new (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('owner','member','demo')),
    name TEXT NOT NULL, passphrase_hash TEXT, timezone TEXT NOT NULL DEFAULT 'UTC',
    created_at TEXT NOT NULL, last_seen_at TEXT, away_since TEXT,
    briefing TEXT, briefing_hash TEXT, briefing_at TEXT, username TEXT, recovery_email TEXT
  );
  INSERT INTO users_new(id,kind,name,passphrase_hash,timezone,created_at,last_seen_at,away_since,briefing,briefing_hash,briefing_at,username,recovery_email)
    SELECT id,kind,name,passphrase_hash,timezone,created_at,last_seen_at,away_since,briefing,briefing_hash,briefing_at,username,recovery_email FROM users;
  DROP TABLE users;
  ALTER TABLE users_new RENAME TO users;
  CREATE UNIQUE INDEX one_owner ON users(kind) WHERE kind = 'owner';
  CREATE UNIQUE INDEX users_username ON users(username COLLATE NOCASE);
  CREATE UNIQUE INDEX users_recovery ON users(recovery_email COLLATE NOCASE);
  CREATE TABLE mail_usage (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, mails INTEGER NOT NULL DEFAULT 0, letters INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day));
  CREATE TABLE spent (day TEXT NOT NULL, what TEXT NOT NULL, n REAL NOT NULL, PRIMARY KEY (day, what));`,
];

let instance: DatabaseSync | null = null;

export function db(): DatabaseSync {
  if (instance) return instance;
  fs.mkdirSync(path.join(config.dataDir, "files"), { recursive: true, mode: 0o700 });
  const d = new DatabaseSync(path.join(config.dataDir, "elf.db"));
  // WAL + busy_timeout: the web service and the scheduled agent are separate processes on one file.
  d.exec("PRAGMA busy_timeout = 8000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = OFF; PRAGMA synchronous = NORMAL;");
  d.exec("BEGIN IMMEDIATE");
  try {
    const at = (d.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    for (let i = at; i < MIGRATIONS.length; i++) d.exec(MIGRATIONS[i]!);
    if (at < MIGRATIONS.length && d.prepare("PRAGMA foreign_key_check").all().length) throw new Error("The database update left broken links, so it was undone.");
    d.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    d.exec("COMMIT");
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
  d.exec("PRAGMA foreign_keys = ON");
  instance = d;
  return d;
}

export function closeDb() {
  instance?.close();
  instance = null;
}

export const all = <T>(sql: string, ...args: SQLInputValue[]) => db().prepare(sql).all(...args) as T[];
export const get = <T>(sql: string, ...args: SQLInputValue[]) => db().prepare(sql).get(...args) as T | undefined;
export const run = (sql: string, ...args: SQLInputValue[]) => Number(db().prepare(sql).run(...args).changes);

let depth = 0;
export function tx<T>(fn: () => T): T {
  if (depth > 0) return fn();
  db().exec("BEGIN IMMEDIATE");
  depth++;
  try {
    const out = fn();
    db().exec("COMMIT");
    return out;
  } catch (e) {
    db().exec("ROLLBACK");
    throw e;
  } finally {
    depth--;
  }
}

export const newId = () => randomUUID();
export const now = () => new Date().toISOString();
export const getMeta = (key: string) => get<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)?.value;
export const setMeta = (key: string, value: string) =>
  run("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
