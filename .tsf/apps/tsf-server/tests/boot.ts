// Boot a real team on the faux model for a test: a temp data dir, copies of the live team and member settings, a
// random port, and clients over the same HTTP API the browser and the CLI use. Level 2 tests run against member-1, a
// full Level 2 member; team tests use the whole team.
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { TsfClient, memberBase, type SendResult } from "@tsf/shared";
import { loadConfig } from "../src/config.ts";
import { createHttpApp } from "../src/http/app.ts";
import { openTeam } from "../src/team/team.ts";
import { silentLogger } from "#durable";

export const TOKEN = "test-token-0123456789-abcdefghijkl";
const TSF = join(import.meta.dirname, "../../..");
/** The Empty Factory's members: what a {} team file reads as, and what `fresh` boots. */
const TEMPLATE_MEMBERS = ["lead", "member-1", "member-2", "member-3"];
/** This factory's members and the one Level 2 tests run against: the first pages member that does not lead. A {} team
 * file reads as the template's four. */
const LIVE = ((): { lead: string; members: { id: string; list: string }[] } => {
  try {
    const team = JSON.parse(readFileSync(join(TSF, "settings.json"), "utf8")) as { lead?: string; members?: { id: string; list: string }[] };
    if (team.members?.length) return { lead: team.lead ?? team.members[0].id, members: team.members };
  } catch {}
  return { lead: "lead", members: TEMPLATE_MEMBERS.map((id) => ({ id, list: id === "lead" ? "conversations" : "pages" })) };
})();
const MEMBERS = LIVE.members.map((m) => m.id);
/** The member Level 2 tests use by default: member-1 in the Empty Factory. */
export const LEVEL2_MEMBER = "member-1";
const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A temp directory removed after the test file. */
export function tempDir(prefix = "tsf-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** Copy the live team settings and every member's into a fresh dir, or with `fresh` start every file at {} (the
 * template's defaults, whatever the engineer changed in this factory). */
function seed(data: string, fresh = false) {
  if (fresh) writeFileSync(join(data, "settings.json"), "{}\n");
  else copyFileSync(join(TSF, "settings.json"), join(data, "settings.json"));
  for (const id of fresh ? TEMPLATE_MEMBERS : MEMBERS) {
    const file = join(TSF, "members", id, "settings.json");
    mkdirSync(join(data, "members", id), { recursive: true });
    if (fresh) writeFileSync(join(data, "members", id, "settings.json"), "{}\n");
    else if (existsSync(file)) copyFileSync(file, join(data, "members", id, "settings.json"));
  }
}

export interface BootOptions {
  provider?: "faux" | "openrouter";
  /** member-1's jobs dir (the Level 2 tests' factory). */
  jobsDir?: string;
  /** Each member's jobs dir: the real ones with "real". */
  jobs?: "real" | ((id: string) => string | undefined);
  /** The member `factory` and `api` point at. Default LEVEL2_MEMBER (member-1 in the Empty Factory). */
  member?: string;
  /** Start every member's cron ticker, as the real server does. Off by default: tests tick by hand. */
  cron?: boolean;
  /** Start from the template's defaults ({} everywhere) instead of copies of this factory's settings. */
  fresh?: boolean;
}

export async function boot(dir?: string, options: BootOptions = {}) {
  options = { fresh: true, ...options };
  const data = dir ?? tempDir();
  if (!dir) seed(data, options.fresh);
  // A fresh team is the Empty Factory's, missions too, whatever this factory renamed or rewrote.
  const missions = join(data, "prompt_engineering", "members");
  if (options.fresh && !existsSync(missions)) cpSync(join(import.meta.dirname, "fixtures", "empty-factory", "members"), missions, { recursive: true });
  const config = loadConfig({
    TSF_PROVIDER: options.provider ?? "faux",
    TSF_DATA_DIR: data,
    TSF_SETTINGS: join(data, "settings.json"),
    TSF_TOKEN: TOKEN,
    TSF_ENV_FILE: "none",
    TSF_CLIENT_DIR: join(data, "no-client"),
    ...(options.fresh ? { TSF_MISSIONS_DIR: missions } : {}),
  });
  const noJobs = join(data, "no-jobs");
  const member = options.member ?? (options.fresh ? "member-1" : LEVEL2_MEMBER);
  const jobsDir =
    options.jobs === "real"
      ? () => undefined
      : typeof options.jobs === "function"
        ? options.jobs
        : (id: string) => (id === member && options.jobsDir ? options.jobsDir : noJobs);
  const team = await openTeam(config, silentLogger, { services: { deployMonitor: false, telegramMonitor: false }, cron: options.cron === true, jobsDir });
  const { http, hub } = createHttpApp(team);
  const server = http.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const factory = team.member(member)!;
  return {
    data,
    team,
    factory,
    url,
    /** The member's own settings file. */
    settingsFile: join(data, "members", member, "settings.json"),
    /** The member's mission: the Empty Factory's copy in the temp dir with `fresh`, else the real file. */
    missionFile: join(options.fresh ? missions : join(import.meta.dirname, "..", "prompt_engineering", "members"), member, "SYSTEM_PROMPT.md"),
    /** The member's API: /m/<id>. */
    api: new TsfClient(url + memberBase(member), TOKEN),
    /** Unprefixed: the team's routes, and the Lead's. */
    root: new TsfClient(url, TOKEN),
    client: (id: string) => new TsfClient(url + memberBase(id), TOKEN),
    async close() {
      hub.closeAll();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await team.close();
    },
  };
}

export const send = (api: TsfClient, content: string) => api.call<SendResult>("send", { body: { content, waitMs: 30_000 } });

/**
 * Template tests that check the Empty Factory's own tools and sections start from its defaults: every extension and
 * tool on, whatever the live settings turned off. A configured factory keeps its settings in every other test.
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
