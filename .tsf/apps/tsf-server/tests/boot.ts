// Boot a real factory on the faux model for a test: a temp data dir, a copy of the live settings.json, a random port,
// and a client over the same HTTP API the browser and the CLI use.
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { TsfClient, type SendResult } from "@tsf/shared";
import { loadConfig } from "../src/config.ts";
import type { DeployExecutor } from "../src/factory/deploy.ts";
import { openFactory } from "../src/factory/factory.ts";
import type { TelegramApi } from "../src/factory/telegram.ts";
import { createHttpApp } from "../src/http/app.ts";
import { silentLogger } from "#durable";

export const TOKEN = "test-token-0123456789-abcdefghijkl";
const SETTINGS = join(import.meta.dirname, "../../../settings.json");
const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A temp directory removed after the test file. */
export function tempDir(prefix = "tsf-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

export async function boot(
  dir?: string,
  options: {
    jobsDir?: string;
    provider?: "faux" | "openrouter";
    deployExecutor?: DeployExecutor;
    rootDir?: string;
    telegramApi?: TelegramApi;
    telegramToken?: string;
  } = {},
) {
  const data = dir ?? tempDir();
  if (!dir) copyFileSync(SETTINGS, join(data, "settings.json"));
  const config = loadConfig({
    TSF_PROVIDER: options.provider ?? "faux",
    TSF_DATA_DIR: data,
    TSF_SETTINGS: join(data, "settings.json"),
    ...(options.rootDir ? { TSF_ROOT: options.rootDir } : {}),
    TSF_TOKEN: TOKEN,
    TSF_ENV_FILE: "none",
    TSF_CLIENT_DIR: join(data, "no-client"),
  });
  const factory = await openFactory(config, silentLogger, {
    cron: false,
    deployMonitor: false,
    deployExecutor: options.deployExecutor,
    jobsDir: options.jobsDir ?? join(data, "no-jobs"),
    telegramMonitor: false,
    telegramApi: options.telegramApi,
    telegramToken: options.telegramToken,
  });
  const { http, hub } = createHttpApp(factory);
  const server = http.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    data,
    factory,
    url,
    api: new TsfClient(url, TOKEN),
    async close() {
      hub.closeAll();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await factory.close();
    },
  };
}

export const send = (api: TsfClient, content: string) => api.call<SendResult>("send", { body: { content, waitMs: 30_000 } });

/**
 * Template tests that check the Empty Factory's own tools and sections start from its defaults: every extension and
 * tool on, whatever the live settings.json turned off. A configured factory keeps its settings in every other test.
 */
export async function templateDefaults(f: { api: TsfClient }): Promise<void> {
  await f.api.call("settingsPatch", { body: { agent: { disabledExtensions: [], disabledTools: [] } } });
}

/** `expected` appears in `actual` in this order; a configured factory may add its own entries in between. */
export function inOrder(actual: string[], expected: string[]): boolean {
  let i = 0;
  for (const a of actual) if (a === expected[i]) i++;
  return i === expected.length;
}
