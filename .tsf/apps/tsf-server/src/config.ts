// Server configuration: paths found from the .tsf directory, the root .env, and a few TSF_ variables. Everything else
// is in .tsf/settings.json and changes through the app.
//
//   TSF_PORT=4900        TSF_HOST=127.0.0.1 (0.0.0.0 on a sandbox)    TSF_PROVIDER=openrouter|faux
//   TSF_TOKEN            the bearer token (default: generated once into .data/token)
//   TSF_MISSIONS_DIR     where each member's SYSTEM_PROMPT.md lives (default apps/tsf-server/prompt_engineering/members)
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensureToken, loadEnv, port, tsfPaths, type TsfPaths } from "@tsf/shared/node";

export interface Config {
  paths: TsfPaths;
  lastLegacyRun?: number;
  importedRoute?: string;
  mode: "verify" | "connect" | "manual" | "telegram" | "deploy" | "active";
  cronEnabled?: string[];
  host: string;
  port: number;
  provider: "openrouter" | "faux";
  token: string;
  /** apps/tsf-server */
  appDir: string;
  promptsDir: string;
  /** One dir per member, each with its SYSTEM_PROMPT.md (its mission). */
  missionsDir: string;
  harnessDir: string;
  /** The built client the server serves at /. */
  clientDir: string;
  version: string;
  timeZone: string;
  envFiles: string[];
  /** Problems the UI shows in a banner, such as a missing OPENROUTER_API_KEY. */
  warnings: string[];
}

export const APP_DIR = resolve(import.meta.dirname, "..");

export function loadConfig(env = process.env): Config {
  const paths = tsfPaths(env);
  if (existsSync(join(paths.dataDir, "tsf.sqlite"))) throw new Error("TSF-2 data found. Import into a new directory before starting TSF-3.");
  const marker = join(paths.dataDir, "migration-mode");
  const manifest = join(paths.dataDir, "migration.json");
  if (existsSync(manifest) && !existsSync(marker)) throw new Error("Missing migration-mode. Restore the pause file.");
  const migration = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")) : undefined;
  if (existsSync(manifest) && (typeof migration?.offline !== "boolean" || !Number.isSafeInteger(migration.lastLegacyRun) ||
      !existsSync(join(paths.dataDir, "learnharness.sqlite")) || !existsSync(join(paths.dataDir, "members/developer/agent.sqlite")) ||
      !existsSync(join(paths.dataDir, "members/developer/tsf.sqlite"))))
    throw new Error("Incomplete LearnHarness migration. Restore the verified copy.");
  const mode = existsSync(marker) ? readFileSync(marker, "utf8").trim() : "active";
  if (mode !== "active" && mode !== "verify" && mode !== "connect" && mode !== "manual" && mode !== "telegram" && mode !== "deploy") throw new Error("Unknown migration mode");
  if (existsSync(marker) && !migration && mode !== "verify") throw new Error("Missing migration manifest.");
  if (mode !== "verify" && migration?.offline === false) throw new Error("A rehearsal copy cannot be activated.");
  const cronFile = join(paths.dataDir, "migration-cron.json");
  const cronEnabled = migration ? (existsSync(cronFile) ? JSON.parse(readFileSync(cronFile, "utf8")) : []) : undefined;
  if (cronEnabled !== undefined && (!Array.isArray(cronEnabled) || !cronEnabled.every(id => typeof id === "string")))
    throw new Error("Invalid migration-cron.json");
  const envFiles = mode === "verify" || env.TSF_ENV_FILE === "none" ? [] : loadEnv(paths, env);
  const provider = mode === "verify" || env.TSF_PROVIDER === "faux" ? "faux" : "openrouter";
  const warnings: string[] = mode === "active" ? [] : [`LearnHarness migration: ${mode}`];
  const pkg = JSON.parse(readFileSync(join(APP_DIR, "package.json"), "utf8")) as { version: string };
  return {
    paths,
    mode,
    cronEnabled,
    lastLegacyRun: migration?.lastLegacyRun,
    importedRoute: migration?.learningRoute,
    host: mode === "verify" ? "127.0.0.1" : env.TSF_HOST?.trim() || "127.0.0.1",
    port: port(env),
    provider,
    token: ensureToken(paths.dataDir, env),
    appDir: APP_DIR,
    promptsDir: join(APP_DIR, "prompt_engineering"),
    missionsDir: env.TSF_MISSIONS_DIR ? resolve(env.TSF_MISSIONS_DIR) : join(APP_DIR, "prompt_engineering", "members"),
    harnessDir: join(APP_DIR, "harness_engineering"),
    clientDir: env.TSF_CLIENT_DIR ? resolve(env.TSF_CLIENT_DIR) : join(paths.tsfDir, "apps", "tsf-client", "dist"),
    version: pkg.version,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    envFiles,
    warnings,
  };
}
