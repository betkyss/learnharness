// team.sqlite: what the team shares. Conversations and their team messages, each message's deliveries (so a restart
// finishes sending what it started), every member's status line with its history, and the Lead's catch-up cursor.
// node:sqlite, WAL, one migration list keyed by PRAGMA user_version, like tsf.sqlite.
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS = [
  `CREATE TABLE conversations (
     n INTEGER PRIMARY KEY AUTOINCREMENT,
     title TEXT NOT NULL,
     kind TEXT NOT NULL,
     participants TEXT NOT NULL,
     status TEXT NOT NULL,
     created_by TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     summary TEXT
   );
   CREATE TABLE team_messages (
     n INTEGER PRIMARY KEY AUTOINCREMENT,
     conversation INTEGER NOT NULL,
     "from" TEXT NOT NULL,
     "to" TEXT NOT NULL,
     text TEXT NOT NULL,
     refs TEXT NOT NULL DEFAULT '[]',
     at INTEGER NOT NULL,
     request_id TEXT NOT NULL UNIQUE
   );
   CREATE INDEX team_messages_conversation ON team_messages (conversation, n);
   CREATE TABLE deliveries (
     message INTEGER NOT NULL,
     recipient TEXT NOT NULL,
     mode TEXT NOT NULL,
     status TEXT NOT NULL,
     at INTEGER NOT NULL,
     error TEXT,
     PRIMARY KEY (message, recipient)
   );
   CREATE TABLE member_status (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     member TEXT NOT NULL,
     state TEXT NOT NULL,
     text TEXT NOT NULL,
     conversation TEXT,
     at INTEGER NOT NULL
   );
   CREATE INDEX member_status_member ON member_status (member, id);
   CREATE TABLE lead_cursor (
     key TEXT PRIMARY KEY,
     message INTEGER NOT NULL,
     status INTEGER NOT NULL
   );`,
  // An archived conversation leaves the Lead's list; Settings > Team > Conversations still shows it.
  `ALTER TABLE conversations ADD COLUMN archived_at INTEGER;`,
  // A decision asked of the engineer, as JSON, with its answer once given.
  `ALTER TABLE team_messages ADD COLUMN decision TEXT;`,
];

export function openTeamDb(path: string): DatabaseSync {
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
