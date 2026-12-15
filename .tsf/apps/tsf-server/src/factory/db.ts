// tsf.sqlite: what the factory owns next to the agent's own database (agent.sqlite): pages and folders, cron run
// history and traces. node:sqlite, WAL, one migration list keyed by PRAGMA user_version.
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS = [
  `CREATE TABLE views (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     html TEXT NOT NULL,
     version INTEGER NOT NULL,
     position INTEGER NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     by TEXT NOT NULL
   );
   CREATE TABLE cron_runs (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     job_id TEXT NOT NULL,
     scheduled_for INTEGER NOT NULL,
     at INTEGER NOT NULL,
     status TEXT NOT NULL,
     submission_id INTEGER,
     error TEXT,
     UNIQUE (job_id, scheduled_for)
   );
   CREATE TABLE runs (
     id INTEGER PRIMARY KEY,
     conversation_id INTEGER NOT NULL,
     source TEXT NOT NULL,
     label TEXT NOT NULL,
     prompt TEXT NOT NULL,
     started_at INTEGER NOT NULL,
     ended_at INTEGER NOT NULL,
     status TEXT NOT NULL,
     turns INTEGER NOT NULL DEFAULT 0,
     tool_calls INTEGER NOT NULL DEFAULT 0,
     errors INTEGER NOT NULL DEFAULT 0,
     input INTEGER NOT NULL DEFAULT 0,
     output INTEGER NOT NULL DEFAULT 0,
     cache_read INTEGER NOT NULL DEFAULT 0,
     cache_write INTEGER NOT NULL DEFAULT 0,
     cost REAL NOT NULL DEFAULT 0,
     models TEXT NOT NULL DEFAULT '[]'
   );
   CREATE INDEX runs_started ON runs (started_at);
   CREATE TABLE steps (
     id INTEGER PRIMARY KEY,
     run_id INTEGER NOT NULL,
     kind TEXT NOT NULL,
     name TEXT NOT NULL,
     at INTEGER NOT NULL,
     duration_ms INTEGER,
     input INTEGER,
     output INTEGER,
     cache_read INTEGER,
     cache_write INTEGER,
     cost REAL NOT NULL DEFAULT 0,
     is_error INTEGER NOT NULL DEFAULT 0,
     preview TEXT NOT NULL DEFAULT '',
     args TEXT,
     thinking_chars INTEGER,
     stop_reason TEXT
   );
   CREATE INDEX steps_run ON steps (run_id);`,
  `ALTER TABLE views RENAME TO pages;
   ALTER TABLE pages ADD COLUMN folder TEXT;
   CREATE TABLE folders (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     parent TEXT,
     position INTEGER NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     by TEXT NOT NULL
   );`,
  // LearnHarness Kanban SDLC tickets (user_version 3 on upgraded v1 databases).
  `CREATE TABLE tickets (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL,
     priority TEXT NOT NULL DEFAULT 'normal',
     position INTEGER NOT NULL,
     plan TEXT NOT NULL DEFAULT '[]',
     notes TEXT NOT NULL DEFAULT '[]',
     proofs TEXT NOT NULL DEFAULT '[]',
     worktree TEXT,
     branch TEXT,
     gate TEXT,
     merged_commit TEXT,
     deployed_commit TEXT,
     deploy_error TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );`,
  // Level 2: model calls outside agent runs, specialized subagents, durable jobs, user preferences and tool summaries.
  `CREATE TABLE aux_calls (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     kind TEXT NOT NULL,
     caller TEXT NOT NULL,
     model TEXT NOT NULL,
     at INTEGER NOT NULL,
     ms INTEGER NOT NULL DEFAULT 0,
     cost REAL NOT NULL DEFAULT 0,
     detail TEXT NOT NULL DEFAULT ''
   );
   CREATE INDEX aux_calls_at ON aux_calls (at);
   CREATE TABLE subagents (
     n INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT NOT NULL UNIQUE,
     request TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     conversation_id INTEGER NOT NULL,
     submission_id INTEGER,
     status TEXT NOT NULL,
     stop_reason TEXT,
     spec TEXT NOT NULL,
     parent TEXT NOT NULL,
     started_at INTEGER NOT NULL,
     ended_at INTEGER,
     result TEXT,
     warned INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE job_runs (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     job_id TEXT NOT NULL,
     job_name TEXT NOT NULL,
     trigger TEXT NOT NULL,
     request TEXT UNIQUE,
     status TEXT NOT NULL,
     started_at INTEGER NOT NULL,
     ended_at INTEGER,
     input TEXT,
     result TEXT,
     summary TEXT,
     error TEXT
   );
   CREATE TABLE job_steps (
     run_id INTEGER NOT NULL,
     key TEXT NOT NULL,
     kind TEXT NOT NULL,
     status TEXT NOT NULL,
     started_at INTEGER NOT NULL,
     ended_at INTEGER,
     note TEXT,
     cost REAL NOT NULL DEFAULT 0,
     value TEXT,
     subagent_id TEXT,
     PRIMARY KEY (run_id, key)
   );
   ALTER TABLE cron_runs ADD COLUMN job_run_id INTEGER;
   CREATE TABLE preferences (
     n INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT NOT NULL UNIQUE,
     text TEXT NOT NULL,
     weight INTEGER NOT NULL,
     load TEXT NOT NULL,
     condition TEXT,
     source TEXT NOT NULL,
     page_id TEXT,
     page_title TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE TABLE tool_summaries (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     conversation_id INTEGER NOT NULL,
     call_ids TEXT NOT NULL,
     first_call TEXT NOT NULL UNIQUE,
     text TEXT NOT NULL,
     model TEXT NOT NULL,
     cost REAL NOT NULL DEFAULT 0,
     at INTEGER NOT NULL
   );
   CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  // A job run the agent started reports back to it when it ends.
  `ALTER TABLE job_runs ADD COLUMN notify INTEGER NOT NULL DEFAULT 0;`,
  // Pages that work as a running factory's list (reports, briefs): a tag chip, a headline, the run that made it. And the
  // component stash: page-kit snippets the agent reuses.
  `ALTER TABLE pages ADD COLUMN tag TEXT;
   ALTER TABLE pages ADD COLUMN headline TEXT;
   ALTER TABLE pages ADD COLUMN origin_run INTEGER;
   ALTER TABLE pages ADD COLUMN origin_job_run INTEGER;
   CREATE TABLE components (
     name TEXT PRIMARY KEY,
     description TEXT NOT NULL,
     html TEXT NOT NULL,
     by TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );`,
  `CREATE TABLE telegram_gate_requests (
     chat_id INTEGER NOT NULL,
     ticket_id TEXT NOT NULL,
     gate_key TEXT NOT NULL,
     refresh_at INTEGER,
     awaiting INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (chat_id, ticket_id, gate_key)
   );
   CREATE TABLE telegram_gate_messages (
     chat_id INTEGER NOT NULL,
     ticket_id TEXT NOT NULL,
     gate_key TEXT NOT NULL,
     message_id INTEGER NOT NULL,
     sent_at INTEGER NOT NULL,
     from_user INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (chat_id, message_id),
     FOREIGN KEY (chat_id, ticket_id, gate_key) REFERENCES telegram_gate_requests ON DELETE CASCADE
   );
   CREATE INDEX telegram_gate_message_request ON telegram_gate_messages (chat_id, ticket_id, gate_key);`,
  `ALTER TABLE tickets ADD COLUMN local_commit TEXT;`,
  `CREATE TABLE learning_consents (
     run_id INTEGER PRIMARY KEY REFERENCES job_runs(id),
     description TEXT NOT NULL,
     approved INTEGER
   );
   CREATE TABLE learning_reports (
     id INTEGER PRIMARY KEY REFERENCES job_runs(id),
     run_id INTEGER NOT NULL REFERENCES job_runs(id),
     title TEXT NOT NULL,
     source TEXT NOT NULL,
     trigger TEXT NOT NULL,
     end INTEGER NOT NULL,
     html TEXT,
     record TEXT NOT NULL,
     remaining INTEGER NOT NULL
   );
   CREATE INDEX learning_period ON learning_reports(end);
   CREATE TABLE learning_schedules (id TEXT PRIMARY KEY, schedule TEXT NOT NULL, since INTEGER NOT NULL);`,
  `ALTER TABLE tickets ADD COLUMN learning_run_id INTEGER REFERENCES learning_consents(run_id);
   CREATE UNIQUE INDEX learning_ticket ON tickets(learning_run_id) WHERE learning_run_id IS NOT NULL;`,
  `ALTER TABLE telegram_gate_requests ADD COLUMN draft TEXT;
   ALTER TABLE telegram_gate_requests ADD COLUMN input_mode TEXT;
   CREATE TABLE telegram_details (
     id TEXT PRIMARY KEY,
     chat_id INTEGER NOT NULL,
     body TEXT NOT NULL
   );`,
  `ALTER TABLE tickets ADD COLUMN episode_key TEXT;
   ALTER TABLE tickets ADD COLUMN discussion TEXT;
   CREATE UNIQUE INDEX episode_ticket ON tickets(episode_key) WHERE episode_key IS NOT NULL;
   CREATE TABLE deleted_episodes (episode_key TEXT PRIMARY KEY);
   CREATE TRIGGER remember_episode AFTER DELETE ON tickets WHEN OLD.episode_key IS NOT NULL
     BEGIN INSERT OR IGNORE INTO deleted_episodes VALUES(OLD.episode_key); END;
   CREATE TABLE learning_episodes (
     report INTEGER NOT NULL REFERENCES learning_reports(id) ON DELETE CASCADE,
     episode TEXT NOT NULL, detail TEXT NOT NULL, PRIMARY KEY(report,episode)
   );`,
  `CREATE TABLE learning_catalogues (
    report INTEGER PRIMARY KEY REFERENCES learning_reports(id) ON DELETE CASCADE,
    view TEXT NOT NULL, legacy_metrics TEXT
  );`,
  // Retire unsubmitted lesson drafts without marking their groups as deleted.
  // Already queued tickets and their previous selections remain intact.
  `CREATE TABLE archived_lesson_drafts AS
     SELECT * FROM tickets WHERE status IN ('discussion','cancelled') AND episode_key IS NOT NULL;
   UPDATE tickets SET episode_key=NULL WHERE id IN (SELECT id FROM archived_lesson_drafts);
   DELETE FROM tickets WHERE id IN (SELECT id FROM archived_lesson_drafts);
   ALTER TABLE tickets ADD COLUMN report_context TEXT;`,
];

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
  const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  for (let v = user_version; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return db;
}
