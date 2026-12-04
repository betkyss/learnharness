// Server configuration: paths found from the .tsf directory, the root .env, and a few TSF_ variables. Everything else
// is in .tsf/settings.json and changes through the app.
//
//   TSF_PORT=4900        TSF_HOST=127.0.0.1 (0.0.0.0 on a sandbox)    TSF_PROVIDER=openrouter|faux
//   TSF_TOKEN            the bearer token (default: generated once into .data/token)
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensureToken, loadEnv, port, tsfPaths, type TsfPaths } from "@tsf/shared/node";

export interface Config {
  paths: TsfPaths;
  host: string;
  port: number;
  provider: "openrouter" | "faux";
  token: string;
  /** apps/tsf-server */
  appDir: string;
  promptsDir: string;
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
  const envFiles = env.TSF_ENV_FILE === "none" ? [] : loadEnv(paths, env);
  const provider = env.TSF_PROVIDER === "faux" ? "faux" : "openrouter";
  const warnings: string[] = [];
  if (provider === "openrouter" && !env.OPENROUTER_API_KEY?.trim())
    warnings.push(`OPENROUTER_API_KEY is not set. Add it to ${join(paths.rootDir, ".env")} and restart the factory.`);
  const pkg = JSON.parse(readFileSync(join(APP_DIR, "package.json"), "utf8")) as { version: string };
  return {
    paths,
    host: env.TSF_HOST?.trim() || "127.0.0.1",
    port: port(env),
    provider,
    token: ensureToken(paths.dataDir, env),
    appDir: APP_DIR,
    promptsDir: join(APP_DIR, "prompt_engineering"),
    harnessDir: join(APP_DIR, "harness_engineering"),
    clientDir: env.TSF_CLIENT_DIR ? resolve(env.TSF_CLIENT_DIR) : join(paths.tsfDir, "apps", "tsf-client", "dist"),
    version: pkg.version,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    envFiles,
    warnings,
  };
}
