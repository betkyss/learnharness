// Run from tsf-server with Node 24. No source database is ever opened with migrations or for writing.
import { backup, DatabaseSync } from "node:sqlite";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve, dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { LEARNING_JOB } from "@tsf/shared";
import { openDb } from "./factory/db.ts";
import { learningRoute } from "./factory/cron.ts";
import { normalize } from "./factory/settings.ts";
import { memberDefaults, normalizeTeam } from "./team/settings.ts";

const personal = ["runs","steps","aux_calls","subagents","tool_summaries","preferences","meta"];
const domain = ["folders","pages","components","job_runs","job_steps","cron_runs","learning_consents","tickets",
  "learning_schedules","learning_reports","learning_episodes","learning_catalogues","archived_lesson_drafts",
  "deleted_episodes","telegram_gate_requests","telegram_gate_messages","telegram_details"];
const assets = ["images","reports","deploy-state.json","telegram-offset.json"];
const template = resolve(import.meta.dirname, "../../..");
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const save = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
const directory = (path: string) => mkdirSync(path, { mode: 0o700 });
const check = (ok: unknown, what: string) => { if (!ok) throw new Error("Migration check failed: " + what); };
const read = (file: string) => new DatabaseSync(file, { readOnly: true });

function validate(db: DatabaseSync) {
  check(db.prepare("PRAGMA integrity_check").get()?.integrity_check === "ok", "integrity");
  check(!db.prepare("PRAGMA foreign_key_check").get(), "foreign keys");
}
function schema(db: DatabaseSync) {
  return [db.prepare("PRAGMA user_version").get()?.user_version,
    ...db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()];
}
function audit(db: DatabaseSync) {
  validate(db);
  const reference = openDb(":memory:");
  try { check(isDeepStrictEqual(schema(db), schema(reference)), "unrecognized TSF-2 schema"); }
  finally { reference.close(); }
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(row => row.name);
  check(isDeepStrictEqual(names.sort(), [...personal, ...domain].sort()), "table mapping");
  const counts = Object.fromEntries(names.map(name => [name, Number(db.prepare(`SELECT COUNT(*) n FROM "${name}"`).get()!.n)]));
  for (const [table, parent, key] of [["steps","runs","run_id"],["job_steps","job_runs","run_id"],
      ["cron_runs","job_runs","job_run_id"],["pages","job_runs","origin_job_run"],["pages","folders","folder"]]) {
    check(!db.prepare(`SELECT 1 FROM ${table} t WHERE ${key} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${parent} p WHERE p.id=t.${key}) LIMIT 1`).get(), table + " -> " + parent);
  }
  return counts;
}
async function snapshot(from: string, to: string) {
  const db = read(from);
  try { await backup(db, to); } finally { db.close(); }
  chmodSync(to, 0o600);
  const target = read(to);
  try { validate(target); } finally { target.close(); }
}
function copyTree(from: string, to: string) {
  const stat = lstatSync(from);
  if (stat.isDirectory()) {
    directory(to);
    for (const child of readdirSync(from)) copyTree(join(from, child), join(to, child));
  } else {
    check(stat.isFile(), "unexpected link or device");
    copyFileSync(from, to, 1);
    chmodSync(to, 0o600);
    const digest = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
    check(digest(from) === digest(to), "file content");
  }
}
function copyAssets(from: string, to: string) {
  for (const name of assets) if (existsSync(join(from, name))) copyTree(join(from,name),join(to,name));
}

// Both split and reverse copy use exactly the same table allow-list. Keep sqlite_sequence even after deletes.
function transfer(db: DatabaseSync, source: string, tables: string[], write: boolean) {
  db.prepare("ATTACH DATABASE ? AS old").run(source);
  try {
    check(isDeepStrictEqual(schema(db), [db.prepare("PRAGMA old.user_version").get()?.user_version,
      ...db.prepare("SELECT type,name,sql FROM old.sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()]), "schema drift");
    db.exec("BEGIN");
    for (const name of tables) {
      if (write) db.exec(`INSERT INTO main.${name} SELECT * FROM old.${name};
        DELETE FROM main.sqlite_sequence WHERE name='${name}';
        INSERT INTO main.sqlite_sequence SELECT * FROM old.sqlite_sequence WHERE name='${name}'`);
      for (const table of [name, `sqlite_sequence WHERE name='${name}'`]) {
        const a = `SELECT * FROM main.${table}`, b = `SELECT * FROM old.${table}`;
        check(!db.prepare(a + " EXCEPT " + b + " LIMIT 1").get() && !db.prepare(b + " EXCEPT " + a + " LIMIT 1").get(), name);
        check(db.prepare(`SELECT (SELECT COUNT(*) FROM main.${table}) = (SELECT COUNT(*) FROM old.${table}) AS ok`).get()?.ok, name + " count");
      }
    }
    db.exec("COMMIT");
    validate(db);
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.exec("DETACH DATABASE old");
  }
}
function agentHistory(file: string) {
  const agent = read(file);
  try {
    validate(agent);
    const digest = createHash("sha256");
    for (const table of ["entries","submissions","conversations","tasks","documents","document_revisions"]) {
      check(agent.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table), "missing history table " + table);
      digest.update(table);
      const order = table === "document_revisions" ? "document_id, seq" : "id";
      const rows = agent.prepare(`SELECT * FROM ${table} ORDER BY ${order}`);
      rows.setReadBigInts(true);
      for (const row of rows.iterate()) {
        digest.update(JSON.stringify(row, (_key, v) => typeof v === "bigint" ? v.toString() : v));
        digest.update("\n");
      }
    }
    return digest.digest("hex");
  } finally { agent.close(); }
}

function fileHash(path: string): string {
  const stat = lstatSync(path);
  const digest = createHash("sha256");
  if (stat.isFile()) digest.update(readFileSync(path));
  else {
    check(stat.isDirectory(), "unexpected link");
    for (const name of readdirSync(path).sort()) digest.update(JSON.stringify([name,fileHash(join(path,name))]));
  }
  return digest.digest("hex");
}

function settings(source: string, dest: string) {
  const strict = () => { throw new Error("Invalid settings. Resolve warnings before migration."); };
  const raw = json(join(source,"settings.json"));
  const old = normalize(raw, strict);
  const unknown = Object.keys(raw).filter(key => !Object.hasOwn(old,key));
  check(!unknown.length, "unmapped settings: " + unknown.join(", "));
  const { theme, customThemes, brand, animations, hotkeys, cron, ...local } = old;
  const team = normalizeTeam({ ...json(join(template,"settings.json")), look: { theme, customThemes, brand, animations, hotkeys } }, strict);
  check(team.members.map(m => m.id).join() === "lead,developer,analyst", "roster");
  save(join(dest,"settings.json"), team);
  directory(join(dest,"members"));
  for (const m of team.members) {
    const file = join(dest,"members",m.id,"settings.json");
    directory(join(dest,"members",m.id));
    const base = memberDefaults(m,m.id === team.lead);
    const config = {
      ...(m.id === "developer" ? local : { providers: old.providers, models: old.models,
        subagents: old.subagents, toolSummary: old.toolSummary, pages: m.id === "analyst" ? { label: "Отчёты", folders: false } : base.pages }),
      agent: { ...(m.id === "developer" ? old.agent : base.agent), model: m.id === team.lead ? "S+" : "S", thinking: m.id === team.lead ? "medium" : "high" },
      cron: m.id === team.lead ? [] : cron.filter(c => (c.job === LEARNING_JOB) === (m.id === "analyst")),
    };
    save(file, config);
    const next = normalize(json(file),strict,base);
    check(isDeepStrictEqual(old.providers,next.providers) && isDeepStrictEqual(old.models,next.models) &&
      isDeepStrictEqual(config.cron,next.cron) && next.agent.model === config.agent.model && next.agent.thinking === config.agent.thinking, "tier or cron drift");
  }
  const mapping = Object.fromEntries(Object.keys(raw).map(key => [key,
    ["theme","customThemes","brand","animations","hotkeys"].includes(key) ? "team.look" :
    ["providers","models","subagents","toolSummary"].includes(key) ? "all members" :
    key === "cron" ? "developer + analyst by job" : key === "agent" ? "developer + role defaults" : "developer"]));
  return { tiers: old.models.stack.length, schedules: cron.length, mapping };
}
export async function migrate(command: string, from: string, to?: string) {
  const source = resolve(from);
  const dest = to ? resolve(to) : "";
  if (command !== "inspect") {
    check(!!dest && dest !== source && !dest.startsWith(source+"/"), "use a separate destination");
    if (command !== "compare") {
      for (let dir = dirname(dest); ; dir = dirname(dir)) {
        check(!existsSync(join(dir,".git")), "keep private copies outside Git");
        if (dirname(dir) === dir) break;
      }
    }
  }
  const legacy = join(source,"tsf.sqlite");
  if (command === "inspect" || command === "snapshot" || command === "offline-snapshot") {
    const tsf = join(source,".tsf");
    const dir = join(tsf,"apps/tsf-server/.data");
    const db = read(join(dir,"tsf.sqlite"));
    let counts;
    try { counts = audit(db); } finally { db.close(); }
    if (command === "inspect") return counts;
    const offline = command === "offline-snapshot";
    const stopped = () => check(!existsSync(join(dir,"agent.sqlite.lock")), "stop TSF-2 first");
    if (offline) stopped();
    directory(dest);
    copyTree(join(tsf,"settings.json"), join(dest,"settings.json"));
    for (const db of ["tsf.sqlite","agent.sqlite"]) await snapshot(join(dir,db),join(dest,db));
    copyAssets(dir,dest);
    if (offline) {
      stopped();
      for (const name of ["auth.json","token"]) if (existsSync(join(dir,name))) copyTree(join(dir,name),join(dest,name));
    }
    save(join(dest,"snapshot.json"), { offline });
    return { offline, counts };
  }
  if (command === "import" || command === "compare") {
    const write = command === "import";
    const { offline } = json(join(source,"snapshot.json"));
    const db = read(legacy);
    let counts, last;
    try { counts = audit(db); last = db.prepare("SELECT coalesce(max(id),0) n FROM job_runs").get()!.n; }
    finally { db.close(); }
    const data = join(dest,"data"), developer = join(data,"members/developer");
    let config;
    if (write) {
      directory(dest);
      directory(data);
      writeFileSync(join(data,"migration-mode"),"verify\n",{flag:"wx",mode:0o600});
      save(join(data,"migration-cron.json"),[]);
      config = settings(source,dest);
      directory(join(data,"members"));
      directory(developer);
      await snapshot(join(source,"agent.sqlite"),join(developer,"agent.sqlite"));
      copyAssets(source,data);
      if (offline) for (const name of ["auth.json","token"]) {
        if (existsSync(join(source,name))) copyTree(join(source,name),join(name === "token" ? data : developer,name));
      }
    }
    for (const [file,tables] of [[join(data,"learnharness.sqlite"),domain],[join(developer,"tsf.sqlite"),personal]] as const) {
      const target = write ? openDb(file) : read(file);
      try { transfer(target,legacy,tables,write); } finally { target.close(); }
    }
    const historyHash = agentHistory(join(source,"agent.sqlite"));
    check(historyHash === agentHistory(join(developer,"agent.sqlite")), "agent history");
    const fileHashes = Object.fromEntries(assets.filter(name => existsSync(join(source,name))).map(name => {
      const hash = fileHash(join(source,name));
      check(hash === fileHash(join(data,name)), name);
      return [name,hash];
    }));
    const previous = normalize(json(join(source,"settings.json")), () => { throw new Error("Invalid source settings"); });
    const route = learningRoute(previous);
    const analyst = normalize(json(join(dest,"members/analyst/settings.json")), () => { throw new Error("Invalid Analyst settings"); });
    check(learningRoute(analyst) === route, "learning route");
    const manifest = { offline, lastLegacyRun: last, historyHash, fileHashes, learningRoute: route };
    if (write) save(join(data,"migration.json"),manifest);
    else check(isDeepStrictEqual(json(join(data,"migration.json")),manifest), "manifest mismatch");
    return { counts, config, lastLegacyRun: last };
  }
  if (command === "rollback-copy") {
    const data = join(source,"data"), dev = join(data,"members/developer");
    for (const member of ["developer","analyst","lead"])
      check(!existsSync(join(data,"members",member,"agent.sqlite.lock")), "stop TSF-3 first");
    directory(dest);
    const db = openDb(join(dest,"tsf.sqlite"));
    try {
      transfer(db,join(data,"learnharness.sqlite"),domain,true);
      transfer(db,join(dev,"tsf.sqlite"),personal,true);
      const counts = audit(db);
      await snapshot(join(dev,"agent.sqlite"),join(dest,"agent.sqlite"));
      copyAssets(data,dest);
      // The engineer reconciles a rotated Developer profile separately. Never revive a removed key.
      const offline = json(join(data,"migration.json")).offline;
      if (offline && existsSync(join(dev,"auth.json"))) copyTree(join(dev,"auth.json"),join(dest,"auth.json"));
      if (offline && existsSync(join(data,"token"))) copyTree(join(data,"token"),join(dest,"token"));
      return counts;
    } finally { db.close(); }
  }
  throw new Error("Expected inspect, snapshot, offline-snapshot, import, compare, or rollback-copy.");
}
if (import.meta.main) {
  process.umask(0o077);
  const [command,from,to] = process.argv.slice(2);
  if (!from || (command !== "inspect" && !to)) throw new Error("Specify a source and a fresh destination.");
  console.log(JSON.stringify(await migrate(command,from,to)));
}
