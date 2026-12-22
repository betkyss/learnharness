// Node-only helpers the server and the CLI share: where the factory lives, the root .env, and the bearer token.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const DEFAULT_PORT = 4900;

export interface TsfPaths {
  /** The .tsf directory. */
  tsfDir: string;
  /** The codebase the factory sits in: the directory that holds .tsf/. */
  rootDir: string;
  /** .tsf/settings.json */
  settingsFile: string;
  /** The server's runtime data: databases, token, logs. */
  dataDir: string;
}

/** Walk up from `start` to the directory that holds settings.json and apps/tsf-server. TSF_DIR overrides. */
export function findTsfDir(start = import.meta.dirname, env = process.env): string {
  if (env.TSF_DIR) return resolve(env.TSF_DIR);
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, "settings.json")) && existsSync(join(dir, "apps", "tsf-server"))) return dir;
    const nested = join(dir, ".tsf");
    if (existsSync(join(nested, "settings.json"))) return nested;
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`No .tsf directory above ${start}. Set TSF_DIR.`);
    dir = parent;
  }
}

export function tsfPaths(env = process.env): TsfPaths {
  const tsfDir = findTsfDir(import.meta.dirname, env);
  return {
    tsfDir,
    rootDir: env.TSF_ROOT ? resolve(env.TSF_ROOT) : dirname(tsfDir),
    settingsFile: env.TSF_SETTINGS ? resolve(env.TSF_SETTINGS) : join(tsfDir, "settings.json"),
    dataDir: env.TSF_DATA_DIR ? resolve(env.TSF_DATA_DIR) : join(tsfDir, "apps", "tsf-server", ".data"),
  };
}

/** Level 3: where one member of the team keeps its own files. Every path derives from the team's settings file, data dir
 * and the server's app dir, so TSF_SETTINGS and TSF_DATA_DIR keep meaning the team's. */
export interface MemberPaths {
  id: string;
  /** .tsf/members/<id>/settings.json: the Level 2 settings schema. */
  settingsFile: string;
  /** .tsf/apps/tsf-server/.data/members/<id>/: agent.sqlite, tsf.sqlite, the model cache. */
  dataDir: string;
  /** apps/tsf-server/prompt_engineering/members/<id>/SYSTEM_PROMPT.md: its mission. */
  missionFile: string;
  /** apps/tsf-server/jobs/<id>/: its durable jobs. */
  jobsDir: string;
}

/** `missionsDir` holds one dir per member with its SYSTEM_PROMPT.md: the app's prompt_engineering/members unless the
 * server's TSF_MISSIONS_DIR moves it (the tests boot the Empty Factory's missions from a fixture). */
export function memberPaths(paths: TsfPaths, appDir: string, id: string, missionsDir = join(appDir, "prompt_engineering", "members")): MemberPaths {
  return {
    id,
    settingsFile: join(dirname(paths.settingsFile), "members", id, "settings.json"),
    dataDir: join(paths.dataDir, "members", id),
    missionFile: join(missionsDir, id, "SYSTEM_PROMPT.md"),
    jobsDir: join(appDir, "jobs", id),
  };
}

/** Parse a .env file. Quoted values keep everything inside the quotes; unquoted ones end at an inline comment. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const quoted = m[2].match(/^(['"])(.*)\1/);
    const value = quoted ? quoted[2] : m[2].replace(/\s+#.*$/, "").replace(/^#.*$/, "").trim();
    out[m[1]] = value;
  }
  return out;
}

/** Load the codebase's root .env, then .tsf/.env, into `env` without overriding variables already set. */
export function loadEnv(paths: TsfPaths, env = process.env): string[] {
  const loaded: string[] = [];
  for (const file of [join(paths.rootDir, ".env"), join(paths.tsfDir, ".env")]) {
    if (!existsSync(file)) continue;
    for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8"))))
      if (env[key] === undefined && value !== "") env[key] = value;
    loaded.push(file);
  }
  return loaded;
}

/** The bearer token: TSF_TOKEN, else <dataDir>/token, created once (mode 600). */
export function ensureToken(dataDir: string, env = process.env): string {
  if (env.TSF_TOKEN?.trim()) return env.TSF_TOKEN.trim();
  const file = join(dataDir, "token");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const token = `tsf_${randomBytes(24).toString("base64url")}`;
  writeFileSync(file, token + "\n", { mode: 0o600 });
  return token;
}

/** The token without creating one, for clients. */
export function readToken(dataDir: string, env = process.env): string | undefined {
  if (env.TSF_TOKEN?.trim()) return env.TSF_TOKEN.trim();
  const file = join(dataDir, "token");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : undefined;
}

export const port = (env = process.env): number => {
  const n = Number(env.TSF_PORT);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_PORT;
};
