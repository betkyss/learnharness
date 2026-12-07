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
