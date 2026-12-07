// The factory end to end on the faux model: free, offline, deterministic. Each test opens a real server on a random port
// over a temp data dir and settings file, and talks to it through the same HTTP API the browser and the CLI use.
import assert from "node:assert/strict";
import fs, { statSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { normalizeContext } from "@earendil-works/pi-ai";
import { imageCreateTool } from "../harness_engineering/images/tools/image-create.ts";
import { imageEditTool } from "../harness_engineering/images/tools/image-edit.ts";
import { checkKanbanGuard } from "../harness_engineering/kanban/guard.ts";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { settingsTool } from "../harness_engineering/tsf/tools/settings.ts";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  DEFAULT_STACK,
  DEPLOY_PENDING_JOB_ID,
  WORK_BOARD_JOB_ID,
  TsfClient,
  TsfError,
  type AuthLoginState,
  type AuthLoginStatus,
  type AuthState,
  type CronStatus,
  type CustomTheme,
  type DeployTargetStatus,
  type FactoryState,
  type PromptInfo,
  type SendResult,
  type Ticket,
  type TicketMeta,
  type UploadResult,
  type Folder,
  type Page,
  type PageTree,
  type Settings,
  type Snippet,
  type TracesPage,
} from "@tsf/shared";
import { loadConfig } from "../src/config.ts";
import type { DeployExecutor } from "../src/factory/deploy.ts";
import { openFactory, type Factory } from "../src/factory/factory.ts";
import { TicketError } from "../src/factory/tickets.ts";
import { createWorktree, git, mergePinnedCommit } from "../src/factory/worktree.ts";
import { createHttpApp } from "../src/http/app.ts";
import { FileCredentialStore, FileModelsStore, call, say, installScriptedFaux, createModelCatalog, loadPrompt, MAX_OUTPUT_TOKENS, nestHeadings, silentLogger } from "#durable";

const TOKEN = "test-token-0123456789-abcdefghijkl";
const SETTINGS = join(import.meta.dirname, "../../../settings.json");
const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

async function boot(dir?: string, provider = "faux", deployExecutor?: DeployExecutor, rootDir?: string) {
  const data = dir ?? mkdtempSync(join(tmpdir(), "tsf-test-"));
  if (!dir) {
    dirs.push(data);
    copyFileSync(SETTINGS, join(data, "settings.json"));
  }
  const cfg = loadConfig({
    TSF_PROVIDER: provider,
    TSF_DATA_DIR: data,
    TSF_SETTINGS: join(data, "settings.json"),
    ...(rootDir ? { TSF_ROOT: rootDir } : {}),
    TSF_TOKEN: TOKEN,
    TSF_ENV_FILE: "none",
    TSF_CLIENT_DIR: join(data, "no-client"),
  });
  const factory = await openFactory(cfg, silentLogger, { cron: false, deployMonitor: false, deployExecutor });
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

const send = (api: TsfClient, content: string) => api.call<SendResult>("send", { body: { content, waitMs: 30_000 } });
const toolNames = async (factory: Factory) => (await factory.agent().conversation.agent(factory.durable.ctx)).tools.map((t) => t.name);

test("the API needs the token, and the browser trades it for a session cookie", async () => {
  const f = await boot();
  try {
    assert.equal((await new TsfClient(f.url).call<{ ok: boolean }>("health")).ok, true);
    await assert.rejects(new TsfClient(f.url).call("state"), (e: TsfError) => e.status === 401);
    await assert.rejects(new TsfClient(f.url, "wrong").call("state"), (e: TsfError) => e.status === 401);
    const login = await fetch(`${f.url}/auth?token=${TOKEN}`, { redirect: "manual" });
    assert.equal(login.status, 302);
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    assert.match(cookie, /^tsf_session=/);
    assert.ok(!cookie.includes(TOKEN), "the cookie never carries the token itself");
    const state = await fetch(`${f.url}/v1/state`, { headers: { cookie } });
    assert.equal(state.status, 200);
    assert.equal((await fetch(`${f.url}/auth?token=nope`, { redirect: "manual" })).headers.get("location"), "/?auth=failed");
  } finally {
    await f.close();
  }
});

test("the agent builds a page with pages_create, and people can rename and delete it", async () => {
  const f = await boot();
  try {
    const answer = await send(f.api, "build me a dashboard page");
    assert.equal(answer.status, "done");
    const state = await f.api.call<FactoryState>("state");
    assert.deepEqual(state.pages.map((p) => p.id), ["hello"]);
    const page = await f.api.call<Page>("pageGet", { params: { id: "hello" } });
    assert.match(page.html, /class="chart"/);
    assert.equal(page.by, "agent");
    await send(f.api, "refresh it");
    assert.equal((await f.api.call<Page>("pageGet", { params: { id: "hello" } })).version, 2);
    const renamed = await f.api.call<Page>("pageUpdate", { params: { id: "hello" }, body: { title: "Overview" } });
    assert.equal(renamed.title, "Overview");
    assert.equal(renamed.by, "user");
    await f.api.call("pageDelete", { params: { id: "hello" } });
    assert.equal((await f.api.call<FactoryState>("state")).pages.length, 0);
  } finally {
    await f.close();
  }
});

test("folders: pages move in and out, folders nest, and deleting a folder deletes what is inside", async () => {
  const f = await boot();
  try {
    await f.api.call<Folder>("folderCreate", { body: { title: "Reports" } });
    await f.api.call<Folder>("folderCreate", { body: { title: "Weekly", parent: "reports" } });
    await assert.rejects(f.api.call("folderCreate", { body: { title: "Reports" } }), (e: TsfError) => e.status === 400);
    await assert.rejects(f.api.call("folderUpdate", { params: { id: "reports" }, body: { parent: "weekly" } }), (e: TsfError) => e.status === 400);
    await f.api.call<Page>("pageCreate", { body: { title: "Monday", html: "<p>1</p>", folder: "weekly" } });
    await f.api.call<Page>("pageCreate", { body: { title: "Loose", html: "<p>2</p>" } });
    let tree = await f.api.call<PageTree>("pageList");
    assert.equal(tree.pages.find((p) => p.id === "monday")?.folder, "weekly");
    assert.equal(tree.pages.find((p) => p.id === "loose")?.folder, null);
    const moved = await f.api.call<Page>("pageUpdate", { params: { id: "loose" }, body: { folder: "reports" } });
    assert.equal(moved.folder, "reports");
    assert.equal(moved.version, 1, "a move is not a new version");
    assert.equal((await f.api.call<Page>("pageUpdate", { params: { id: "loose" }, body: { folder: null } })).folder, null);
    const removed = await f.api.call<{ folders: string[]; pages: string[] }>("folderDelete", { params: { id: "reports" } });
    assert.deepEqual(removed, { folders: ["reports", "weekly"], pages: ["monday"] });
    tree = await f.api.call<PageTree>("pageList");
    assert.deepEqual(tree.folders, []);
    assert.deepEqual(tree.pages.map((p) => p.id), ["loose"]);
  } finally {
    await f.close();
  }
});

test("images: a dropped image uploads, goes with a message, shows in the transcript, and the agent gets its path", async () => {
  const f = await boot();
  try {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const up = await f.api.call<UploadResult>("upload", { body: { data: `data:image/png;base64,${png}` } });
    assert.match(up.file, /^chat-[0-9a-f]{16}\.png$/);
    assert.equal((await fetch(`${f.url}${up.url}`)).status, 200, "served at /images");
    const txt = `data:text/plain;base64,${Buffer.from("not an image").toString("base64")}`;
    await assert.rejects(f.api.call("upload", { body: { data: txt } }), (e: TsfError) => e.status === 400 && /png, jpg, webp and gif/.test(e.message));
    await assert.rejects(f.api.call("send", { body: { content: "x", images: ["../token"] } }), (e: TsfError) => e.status === 400);
    await assert.rejects(f.api.call("send", { body: { content: "x", images: ["chat-0000000000000000.png"] } }), (e: TsfError) => e.status === 400 && /No uploaded image/.test(e.message));
    assert.equal((await f.api.call<SendResult>("send", { body: { content: "What is in this picture?", images: [up.file], waitMs: 10_000 } })).status, "done");
    assert.equal((await f.api.call<SendResult>("send", { body: { content: "", images: [up.file], waitMs: 10_000 } })).status, "done", "images alone are a message");
    const transcript = await (await fetch(`${f.url}/v1/agent/transcript?format=markdown`, { headers: { authorization: `Bearer ${TOKEN}` } })).text();
    assert.match(transcript, /What is in this picture\?\n\n!\[image\]\(\/images\/chat-[0-9a-f]{16}\.png\)/);
    const agents = join(import.meta.dirname, "../prompt_engineering/agents");
    const wrapped = loadPrompt(agents, "factory", "USER_PROMPT_chat_images.md", { text: "What is in this picture?", images: `\`${up.path}\`` });
    assert.ok(wrapped.includes(up.path) && /## Definition Of Done/.test(wrapped), "the agent gets the path to open with read");
  } finally {
    await f.close();
  }
});

test("cron prompts: a job's markdown sections nest under the wrapper's Job section", () => {
  const job = "## Purpose\n\nKeep Pulse current.\n\n```md\n## not a heading\n```\n\n## Definition Of Done\n\n- One sentence.";
  const agents = join(import.meta.dirname, "../prompt_engineering/agents");
  const txt = loadPrompt(agents, "factory", "USER_PROMPT_cron.md", { name: "Pulse", description: "Every 5 minutes", time: "now", prompt: nestHeadings(job) });
  assert.match(txt, /^# Scheduled Run: Pulse$/m);
  assert.match(txt, /^## Job\n\n### Purpose$/m);
  assert.match(txt, /^## not a heading$/m, "headings inside a code fence stay as written");
  assert.equal(txt.match(/^## Definition Of Done$/gm)?.length, 1, "one Definition Of Done at the top level");
  assert.match(txt, /^### Definition Of Done$/m, "the job's own, nested");
});

test("cron: the agent schedules a job, a due tick sends its prompt once, and the run is traced as cron", async () => {
  const f = await boot();
  try {
    await send(f.api, "schedule a check every 5 minutes");
    let jobs = await f.api.call<CronStatus[]>("cronList");
    const job = jobs.find((j) => j.id === "faux-check");
    assert.ok(job, "tsf_cron created the job");
    assert.equal(job.description, "Every 5 minutes");
    await f.api.call("cronUpdate", { params: { id: "faux-check" }, body: { schedule: "* * * * *", enabled: true } });
    f.factory.cron.start(async (j, at, requestId) => f.factory.agent().sendCron(j, at, requestId));
    f.factory.cron.stop();
    const ts = Date.now();
    (f.factory.cron as unknown as { cursor: number }).cursor = ts - 61_000;
    await f.factory.cron.tick(ts);
    (f.factory.cron as unknown as { cursor: number }).cursor = ts - 61_000;
    await f.factory.cron.tick(ts);
    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);
    jobs = await f.api.call<CronStatus[]>("cronList");
    assert.equal(jobs.find((j) => j.id === "faux-check")?.lastRun?.status, "sent");
    const traces = await f.api.call<TracesPage>("traces", { query: { source: "cron" } });
    assert.equal(traces.runs.length, 1, "the same due time ran once");
    assert.equal(traces.runs[0].label, "Faux check");
    assert.equal(traces.runs[0].status, "done");
    const transcript = await (await fetch(`${f.url}/v1/agent/transcript?format=markdown`, { headers: { authorization: `Bearer ${TOKEN}` } })).text();
    assert.match(transcript, /### Cron: Faux check/);
    const manual = await f.api.call<SendResult>("cronRun", { params: { id: "faux-check" }, body: { waitMs: 10_000 } });
    assert.equal(manual.status, "done", "cron run waits for the answer");
    assert.ok(manual.answer?.text, "and returns it");
    await assert.rejects(f.api.call("cronCreate", { body: { name: "Bad", schedule: "every day", prompt: "x" } }), (e: TsfError) => e.status === 400);
  } finally {
    await f.close();
  }
});

test("cron: a gate's skips are counted on the job until a run fires, and Show Cron Runs is a setting", async () => {
  const f = await boot();
  try {
    // Isolate from the live factory's own cron jobs copied from settings.json.
    for (const existing of await f.api.call<CronStatus[]>("cronList")) await f.api.call("cronDelete", { params: { id: existing.id } });
    await f.api.call("cronCreate", { body: { id: "gated", name: "Gated", schedule: "* * * * *", prompt: "Say that the check ran." } });
    let open = false;
    f.factory.cron.setGate((job) => (job.id === "gated" && !open ? "nothing to do" : undefined));
    f.factory.cron.start(async (j, at, requestId) => f.factory.agent().sendCron(j, at, requestId));
    f.factory.cron.stop();
    const cursor = f.factory.cron as unknown as { cursor: number };
    const tickAt = async (now: number) => {
      cursor.cursor = now - 61_000;
      await f.factory.cron.tick(now);
    };
    const gated = async () => (await f.api.call<CronStatus[]>("cronList")).find((j) => j.id === "gated")!;
    const now = Date.now();
    await tickAt(now);
    await tickAt(now + 60_000);
    let job = await gated();
    assert.deepEqual(job.skipped && { reason: job.skipped.reason, count: job.skipped.count }, { reason: "nothing to do", count: 2 });
    assert.equal(job.lastRun, undefined, "a skip sends nothing");
    open = true;
    await tickAt(now + 120_000);
    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);
    job = await gated();
    assert.equal(job.skipped, undefined, "a run that fires clears the count");
    assert.equal(job.lastRun?.status, "sent");
    assert.equal((await f.api.call<Settings>("settingsGet")).showCronRuns, false, "off by default");
    assert.equal((await f.api.call<Settings>("settingsPatch", { body: { showCronRuns: true } })).showCronRuns, true);
    await assert.rejects(f.api.call("settingsPatch", { body: { showCronRuns: "yes" } }), (e: TsfError) => e.status === 400);
  } finally {
    await f.close();
  }
});

test("settings: invalid values are refused, model and thinking reach the agent, tools turn off in one call", async () => {
  const f = await boot();
  try {
    await assert.rejects(f.api.call("settingsPatch", { body: { theme: "neon" } }), (e: TsfError) => e.status === 400 && /theme must be one of/.test(e.message));
    await f.api.call<Settings>("settingsPatch", { body: { agent: { model: "S", thinking: "low" } } });
    const agent = await f.factory.agent().conversation.agent(f.factory.durable.ctx);
    assert.equal(agent.model?.modelId, DEFAULT_STACK.find((m) => m.grade === "S")?.model);
    assert.equal(agent.thinkingLevel, "low");
    assert.ok((await toolNames(f.factory)).includes("bash"));
    for (const tool of ["pages_read", "pages_create", "pages_update", "pages_delete", "tsf_context", "tsf_snippets", "tsf_themes", "image_create", "image_edit"]) assert.ok((await toolNames(f.factory)).includes(tool), tool);
    await f.api.call("toolSet", { params: { name: "bash" }, body: { enabled: false } });
    assert.ok(!(await toolNames(f.factory)).includes("bash"));
    await f.api.call("extensionSet", { params: { name: "images" }, body: { enabled: false } });
    assert.ok(!(await toolNames(f.factory)).includes("image_create"));
    await assert.rejects(f.api.call("extensionSet", { params: { name: "factory" }, body: { enabled: false } }), (e: TsfError) => e.status === 400);
    const state = await f.api.call<FactoryState>("state");
    assert.equal(state.tools.find((t) => t.name === "bash")?.enabled, false);
    const file = JSON.parse(readFileSync(join(f.data, "settings.json"), "utf8")) as Settings;
    assert.deepEqual(file.agent.disabledTools, ["bash"]);
    await f.api.call("settingsPatch", { body: { hotkeys: { cron: "shift+c" } } });
    await assert.rejects(f.api.call("settingsPatch", { body: { hotkeys: { traces: "shift+c" } } }), (e: TsfError) => e.status === 400 && /both/.test(e.message));
    await assert.rejects(f.api.call("settingsPatch", { body: { hotkeys: { cron: "Q" } } }), (e: TsfError) => e.status === 400);
    assert.deepEqual((await f.api.call<Settings>("settingsGet")).hotkeys, { cron: "shift+c" });
    await f.api.call("settingsPatch", { body: { hotkeys: { cron: null } } });
    assert.deepEqual((await f.api.call<Settings>("settingsGet")).hotkeys, {});
    assert.equal((await f.api.call<Settings>("settingsPatch", { body: { animations: { barPulse: "sweep" } } })).animations.barPulse, "sweep");
    await assert.rejects(f.api.call("settingsPatch", { body: { animations: { barPulse: "explode" } } }), (e: TsfError) => e.status === 400);
    const navBars = async () => (await f.api.call<Settings>("settingsGet")).navBars;
    assert.deepEqual(
      (await navBars()).pages.map((n) => n.id),
      ["modeSwitch", "spacer", "boardView", "unselect", "newTicket", "newFolder"],
      "the board's buttons by default",
    );
    await f.api.call("settingsPatch", { body: { navBars: { center: [{ id: "spend", width: "half" }] } } });
    let bars = await navBars();
    assert.deepEqual(bars.center, [{ id: "spend", width: "half", visible: true }], "an item placed in a bar leaves the bar it was in");
    assert.ok(!bars.global.some((n) => n.id === "spend"));
    await f.api.call("settingsPatch", { body: { navBars: { center: [] } } });
    bars = await navBars();
    assert.deepEqual(bars.global.at(-1), { id: "spend", width: "small", visible: false }, "an item in no bar goes home, hidden");
    await assert.rejects(
      f.api.call("settingsPatch", { body: { navBars: { center: [{ id: "status" }], agent: [{ id: "status" }] } } }),
      (e: TsfError) => e.status === 400 && /one bar/.test(e.message),
    );
    await assert.rejects(f.api.call("settingsPatch", { body: { navBars: { center: [{ id: "spend", width: "huge" }] } } }), (e: TsfError) => e.status === 400);
    const forest = await f.api.call<CustomTheme>("themeCreate", { body: { name: "Forest", base: "midnight", colors: { accent: "#7bd88f" }, apply: true } });
    assert.equal(forest.id, "forest");
    assert.equal(forest.colors.accent, "#7bd88f");
    assert.equal(forest.colors.bg, "#0b1020", "unnamed colors come from the base theme");
    assert.equal((await f.api.call<Settings>("settingsGet")).theme, "forest");
    await assert.rejects(f.api.call("themeUpdate", { params: { id: "forest" }, body: { colors: { bg: "red;}</style>" } } }), (e: TsfError) => e.status === 400);
    await assert.rejects(f.api.call("themeCreate", { body: { name: "Midnight" } }), (e: TsfError) => e.status === 400);
    assert.equal((await f.api.call<CustomTheme>("themeUpdate", { params: { id: "forest" }, body: { radius: 14 } })).radius, 14);
    await f.api.call("themeDelete", { params: { id: "forest" } });
    const after = await f.api.call<Settings>("settingsGet");
    assert.equal(after.theme, "factory", "deleting the active theme falls back to the default");
    assert.ok(!after.customThemes.some((t) => t.id === "forest"), "the theme is gone");
  } finally {
    await f.close();
  }
});

test("models: every OpenRouter grade asks for at most 64K output tokens, so a capped key is not reserved for a model's whole limit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tsf-test-"));
  try {
    // OpenRouter's live list, cached and fresh so nothing is fetched, with every stack model offering close to 1M output tokens.
    const ids = [...DEFAULT_STACK.filter((s) => !s.provider).map((s) => s.model), "test/huge-output"];
    const live = ids.map((id) => ({ id, name: id, context_length: 1_048_576, top_provider: { max_completion_tokens: 943_718 }, supported_parameters: ["reasoning", "tools"] }));
    const cacheFile = join(dir, "openrouter-models.json");
    writeFileSync(cacheFile, JSON.stringify({ fetchedAt: Date.now(), data: live }));
    const catalog = createModelCatalog({ provider: "openrouter", cacheFile, log: silentLogger });
    assert.deepEqual(await catalog.ensure(ids), []);
    for (const id of ids) {
      const maxTokens = catalog.models.getModel("openrouter", id)?.maxTokens ?? 0;
      assert.ok(maxTokens > 0 && maxTokens <= MAX_OUTPUT_TOKENS, `${id} asks for ${maxTokens}`);
    }
    assert.equal(catalog.models.getModel("openrouter", "test/huge-output")?.maxTokens, 65_536);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the system prompt renders every section and only takes known variables", async () => {
  const f = await boot();
  const file = join(import.meta.dirname, "../prompt_engineering/agents/factory/SYSTEM_PROMPT.md");
  const original = readFileSync(file, "utf8");
  try {
    // The test copies the live settings.json: start without the engineer's snippets.
    for (const s of (await f.api.call<Settings>("settingsGet")).snippets) await f.api.call("snippetDelete", { params: { id: s.id } });
    const info = await f.api.call<PromptInfo>("promptGet");
    assert.deepEqual(info.sections.map((s) => s.key), ["factory", "pages", "images", "tsf", "kanban"]);
    assert.match(info.rendered, /a Tiny Software Factory/);
    assert.ok(!info.rendered.includes("{{"), "variables are filled in");
    await assert.rejects(f.api.call("promptSet", { body: { template: "Hello {{nope}}" } }), (e: TsfError) => e.status === 400);
    const next = await f.api.call<PromptInfo>("promptSet", { body: { template: `${original}\nAlways answer in English.\n` } });
    assert.match(next.rendered, /Always answer in English/);
    const snippet = await f.api.call<Snippet>("snippetCreate", { body: { title: "Release rules", text: "Never tag a release on a Friday in {{time_zone}}." } });
    assert.equal(snippet.id, "release-rules");
    let info2 = await f.api.call<PromptInfo>("promptGet");
    assert.deepEqual(info2.sections.map((s) => s.key), ["factory", "snippet:release-rules", "pages", "images", "tsf", "kanban"]);
    assert.deepEqual(info2.sections.slice(0, 3).map((s) => [s.kind, s.source]), [["custom", "System prompt"], ["custom", "Snippet: Release rules"], ["extension", "Pages"]]);
    assert.equal(info2.sections[2].origin, "apps/tsf-server/harness_engineering/pages/prompt.md");
    assert.match(info2.rendered, /Never tag a release on a Friday in [A-Za-z_/]+\./);
    await f.api.call("snippetUpdate", { params: { id: "release-rules" }, body: { enabled: false } });
    info2 = await f.api.call<PromptInfo>("promptGet");
    assert.ok(!info2.sections.some((s) => s.key.startsWith("snippet:")), "a disabled snippet is left out");
    await f.api.call("snippetUpdate", { params: { id: "release-rules" }, body: { text: "Ship on Tuesdays.", enabled: true } });
    assert.match((await f.api.call<PromptInfo>("promptGet")).rendered, /Ship on Tuesdays/);
    await assert.rejects(f.api.call("snippetCreate", { body: { title: "Bad", text: "Hi {{nope}}" } }), (e: TsfError) => e.status === 400);
    await assert.rejects(f.api.call("snippetCreate", { body: { title: "Release rules", text: "again" } }), (e: TsfError) => e.status === 400);
    await f.api.call("snippetDelete", { params: { id: "release-rules" } });
    assert.deepEqual(await f.api.call<Snippet[]>("snippetList"), []);
  } finally {
    writeFileSync(file, original);
    await f.close();
  }
});

test("a restart keeps the conversation, pages and settings", async () => {
  const first = await boot();
  await send(first.api, "build me a dashboard page");
  await first.api.call("settingsPatch", { body: { theme: "midnight" } });
  await first.close();
  const second = await boot(first.data);
  try {
    const state = await second.api.call<FactoryState>("state");
    assert.equal(state.settings.theme, "midnight");
    assert.deepEqual(state.pages.map((p) => p.id), ["hello"]);
    const answer = await send(second.api, "run echo still here");
    assert.match(answer.answer?.text ?? "", /still here/);
    const page = await second.api.call<TracesPage>("traces");
    assert.equal(page.runs.length, 2);
  } finally {
    await second.close();
  }
});

test("a hand edit of settings.json applies without a restart", async () => {
  const f = await boot();
  try {
    const fpath = join(f.data, "settings.json");
    // A factory made by init starts from {}, so the file may have no cron list yet.
    const cfg = JSON.parse(readFileSync(fpath, "utf8")) as Partial<Settings>;
    cfg.theme = "paper";
    cfg.cron = [...(cfg.cron ?? []), { id: "hand-made", name: "Hand made", schedule: "0 * * * *", prompt: "Say hi.", enabled: false }];
    writeFileSync(fpath, JSON.stringify(cfg, null, 2));
    let state: FactoryState | undefined;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      state = await f.api.call<FactoryState>("state");
      if (state.settings.theme === "paper") break;
    }
    assert.equal(state?.settings.theme, "paper");
    assert.ok(state?.cron.some((j) => j.id === "hand-made"));
    writeFileSync(fpath, "{ not json");
    await new Promise((r) => setTimeout(r, 600));
    state = await f.api.call<FactoryState>("state");
    assert.ok(state.warnings.some((w) => /not valid JSON/.test(w)));
  } finally {
    await f.close();
  }
});

function liveDir() {
  const dir = mkdtempSync(join(tmpdir(), "tsf-live-test-"));
  dirs.push(dir);
  writeFileSync(join(dir, "settings.json"), JSON.stringify({
    models: { stack: [{ grade: "A", provider: "antigravity", model: "gemini-4-hydrogen", thinking: "xhigh" }] },
  }));
  return dir;
}

test("settings PATCH waits for slow discovery and commits concurrent provider switches in order", async (t) => {
  const f = await boot(liveDir(), "openrouter");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fetchImpl = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], opts?: RequestInit) => {
    if (String(url) !== "https://openrouter.ai/api/v1/models") return fetchImpl(url, opts);
    entered.resolve();
    await release.promise;
    return Response.json({ data: [{ id: "test/slow", name: "Slow catalog lookup" }] });
  });
  const switchTo = (model: string, provider?: string) => f.api.call("settingsPatch", {
    body: { models: { stack: [{ grade: "A", model, provider, thinking: "high" }] } },
  });
  try {
    let responded = false;
    const slow = switchTo("test/slow").then(() => { responded = true; });
    await entered.promise;
    const accepted = Promise.withResolvers<void>();
    const stop = f.factory.settings.subscribe(() => accepted.resolve());
    const latest = switchTo("gpt-6.2-sol", "openai-codex");
    await accepted.promise;
    stop();
    const respondedBeforeDiscovery = responded;
    release.resolve();
    await Promise.all([slow, latest]);
    assert.equal(respondedBeforeDiscovery, false, "HTTP must await durable reconfiguration");
    assert.deepEqual((await f.factory.agent().conversation.agent(f.factory.durable.ctx)).model, {
      provider: "openai-codex", modelId: "gpt-6.2-sol",
    });
  } finally {
    release.resolve();
    await f.close();
  }
});

test("Antigravity OAuth discovers the account catalog, tsf_settings refreshes it, and logout clears it", async (t) => {
  const dir = liveDir();
  const f = await boot(dir, "openrouter");
  const dispatcher = getGlobalDispatcher();
  const mock = new MockAgent();
  mock.disableNetConnect();
  mock.enableNetConnect("127.0.0.1:" + new URL(f.url).port);
  setGlobalDispatcher(mock);
  mock.get("https://oauth2.googleapis.com").intercept({ method: "POST", path: "/token" })
    .reply(200, { access_token: "account-token", refresh_token: "account-refresh", expires_in: 3600 });
  mock.get("https://www.googleapis.com").intercept({ path: "/oauth2/v1/userinfo?alt=json" })
    .reply(200, { email: "factory@example.test" });
  let discovered = "claude-sonnet-5-5-high";
  const fetchImpl = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], opts?: RequestInit) => {
    if (String(url).startsWith(f.url + "/")) return fetchImpl(url, opts);
    if (String(url).endsWith(":loadCodeAssist")) return Response.json({ projectId: "factory-project" });
    if (String(url).endsWith(":fetchAvailableModels")) return Response.json({ models: {
      [discovered]: { displayName: "Factory model", supportsThinking: true, maxTokens: 512_000 },
    } });
    throw new Error("Unexpected request " + new URL(String(url)).pathname);
  });
  const params = { provider: "antigravity" };
  const tool = settingsTool(f.factory);
  const run = (args: Parameters<typeof tool.execute>[0]) => tool.execute(args, {} as never, f.factory.durable.ctx);
  try {
    assert.match(f.factory.state().warnings.join(" "), /Antigravity is not connected/);
    for (const id of ["gemini-4-neon", "gemini-4-hydrogen", "claude-opus-5-5", "claude-sonnet-5-5"]) {
      const info = f.factory.catalog.info(id, "antigravity");
      assert.equal(info?.contextWindow, 1_048_576);
      assert.ok(info?.thinkingLevels.includes(id.startsWith("gemini") ? "xhigh" : "high"));
    }
    await assert.rejects(f.api.call("authLogin", { params, body: { method: "device_code" } }), /only supports/);
    await f.api.call("authLogin", { params, body: { method: "browser" } });
    await f.api.call("authCancel", { params });
    assert.equal(f.factory.auth.loginState(), undefined);
    const login = await f.api.call<AuthLoginState>("authLogin", { params, body: { method: "browser" } });
    assert.equal(login.acceptsCode, true);
    const url = new URL(login.url!);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    const callback = new URL(url.searchParams.get("redirect_uri")!);
    callback.searchParams.set("state", url.searchParams.get("state")!);
    callback.searchParams.set("code", "fixture-code");
    await f.api.call("authCode", { params, body: { code: callback.href } });
    for (let i = 0; i < 100 && f.factory.auth.loginState()?.status === "pending"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const auth = await f.api.call<AuthState>("authStatus");
    assert.equal(auth.login?.status, "completed", auth.login?.error);
    const agy = auth.providers.find((p) => p.id === "antigravity")!;
    assert.equal(agy.source, "Google (factory@example.test)");
    assert.deepEqual(agy.models?.map((m) => m.id), ["claude-sonnet-5-5"]);
    assert.equal(f.factory.state().agent.model.available, false);
    assert.match(f.factory.state().warnings.join(" "), /Workhorse A is unavailable on Google Antigravity/);
    assert.equal(statSync(join(dir, "auth.json")).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, "models-cache.json")).mode & 0o777, 0o600);

    const other = createModelCatalog({ provider: "openrouter", cacheFile: join(dir, "unused"), log: silentLogger });
    assert.ok(other.info("gemini-4-neon", "antigravity"));
    assert.equal(f.factory.catalog.info("gemini-4-neon", "antigravity"), undefined);
    const restored = createModelCatalog({ provider: "openrouter", cacheFile: join(dir, "unused"),
      modelsStore: new FileModelsStore(join(dir, "models-cache.json")), log: silentLogger });
    await restored.refreshProvider("antigravity", { allowNetwork: false });
    assert.deepEqual(await restored.ensure([{ provider: "antigravity", model: "gemini-4-neon" }]), ["gemini-4-neon"]);
    assert.deepEqual(restored.providerModels("antigravity").map((m) => m.id), ["claude-sonnet-5-5"]);

    const read = JSON.stringify((await run({ action: "read" })).output);
    assert.match(read, /openai-codex: configured=false.*gpt-6.2-sol/);
    assert.match(read, /antigravity: configured=true, source=Google \(factory@example.test\), models=claude-sonnet-5-5/);
    discovered = "gemini-4-neon-xhigh";
    assert.ok(!(await run({ action: "update", refresh_provider: "antigravity" })).isError);
    assert.deepEqual(f.factory.catalog.providerModels("antigravity").map((m) => m.id), ["gemini-4-neon"]);
    await run({ action: "update", model: "A", stack: [{ grade: "A", provider: "openai-codex", model: "gpt-6.2-sol", thinking: "max" }] });
    const durableAgent = await f.factory.agent().conversation.agent(f.factory.durable.ctx);
    assert.deepEqual(durableAgent.model, { provider: "openai-codex", modelId: "gpt-6.2-sol" });
    assert.equal(durableAgent.thinkingLevel, "max");
    assert.match(f.factory.state().warnings.join(" "), /OpenAI Codex is not connected/);
    await f.api.call("authLogout", { params });
    assert.equal(await new FileCredentialStore(join(dir, "auth.json")).read("antigravity"), undefined);
    assert.equal(await new FileModelsStore(join(dir, "models-cache.json")).read("antigravity"), undefined);
    assert.ok(f.factory.catalog.info("gemini-4-hydrogen", "antigravity"));
  } finally {
    await f.close();
    setGlobalDispatcher(dispatcher);
    await mock.close();
  }
});

test("Antigravity returns a hard quota error using only the factory credential and never accesses the Pi agent directory", async (t) => {
  const forbidden = [join(homedir(), ".pi", "agent"), process.env.PI_CODING_AGENT_DIR].filter(Boolean) as string[];
  const accessed: string[] = [];
  for (const method of ["existsSync", "readFileSync", "writeFileSync", "renameSync", "chmodSync"] as const) {
    const original = fs[method];
    t.mock.method(fs, method, (...args: unknown[]) => {
      const path = String(args[0]);
      if (forbidden.some((dir) => path.startsWith(dir + "/"))) {
        accessed.push(path);
        throw new Error("Forbidden global account access");
      }
      return Reflect.apply(original, fs, args);
    });
  }
  syncBuiltinESMExports();
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "HEAD") return new Response(null);
    seen.push(new Headers(init?.headers).get("authorization") ?? "");
    if (String(url).endsWith(":loadCodeAssist")) return Response.json({ projectId: "p-test" });
    if (String(url).endsWith(":fetchAvailableModels")) return Response.json({ models: { "claude-opus-4-6-thinking": {} } });
    return Response.json({ error: { status: "RESOURCE_EXHAUSTED", message: "Individual quota reached. Resets in 1 hour." } }, { status: 429 });
  });
  try {
    const catalog = createModelCatalog({ provider: "openrouter", cacheFile: join(liveDir(), "unused"), log: silentLogger });
    const provider = catalog.models.getProvider("antigravity")!;
    const model = catalog.models.getModel("antigravity", "claude-opus-4-6")!;
    const message = await provider.streamSimple(model, normalizeContext({ messages: [{ role: "user", content: "fixture", timestamp: 0 }] }),
      { apiKey: JSON.stringify({ token: "factory-token", projectId: "p-test" }) }).result();
    assert.equal(message.stopReason, "error");
    assert.match(message.errorMessage ?? "", /Quota reached/);
    assert.deepEqual([...new Set(seen)], ["Bearer factory-token"]);
    assert.deepEqual(accessed, []);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("Codex browser login cancels, device login connects, and warnings follow legacy OpenRouter rows", async (t) => {
  const dir = liveDir();
  const previous = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  const f = await boot(dir, "openrouter");
  const fetchImpl = globalThis.fetch;
  const approve = Promise.withResolvers<void>();
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], opts?: RequestInit) => {
    if (String(url).startsWith(f.url + "/")) return fetchImpl(url, opts);
    if (String(url).endsWith("/deviceauth/usercode")) return Response.json({ device_auth_id: "fixture", user_code: "CODE", interval: 0 });
    if (String(url).endsWith("/deviceauth/token")) {
      await approve.promise;
      return Response.json({ authorization_code: "fixture-code", code_verifier: "verifier" });
    }
    if (String(url).endsWith("/oauth/token")) {
      const payload = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture-account" } };
      return Response.json({ access_token: `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.test`, refresh_token: "fixture", expires_in: 3600 });
    }
    throw new Error("Unexpected request " + new URL(String(url)).pathname);
  });
  const params = { provider: "openai-codex" };
  try {
    await f.api.call("settingsPatch", { body: { models: { stack: [{ grade: "A", ...params, model: "gpt-6.2-sol", thinking: "max" }] } } });
    assert.match(f.factory.state().warnings.join(" "), /OpenAI Codex is not connected/);
    const browser = await f.api.call<AuthLoginState>("authLogin", { params, body: { method: "browser" } });
    assert.equal(new URL(browser.url!).searchParams.get("code_challenge_method"), "S256");
    await f.api.call("authCancel", { params });
    await assert.rejects(f.api.call("authCode", { params, body: { code: "cancelled" } }), /No active/);
    const device = await f.api.call<AuthLoginState>("authLogin", { params, body: { method: "device_code" } });
    assert.equal(device.userCode, "CODE");
    assert.equal(device.verificationUri, "https://auth.openai.com/codex/device");
    approve.resolve();
    for (let i = 0; i < 200 && f.factory.auth.loginState()?.status === "pending"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(f.factory.auth.loginState()?.status, "completed", f.factory.auth.loginState()?.error);
    assert.deepEqual(f.factory.state().warnings, []);
    const create = await imageCreateTool(f.factory).execute({ prompt: "fixture" }, {} as never, f.factory.durable.ctx);
    const edit = await imageEditTool(f.factory).execute({ prompt: "fixture", images: ["unused.png"] }, {} as never, f.factory.durable.ctx);
    for (const result of [create, edit]) {
      assert.equal(result.isError, true);
      assert.match(JSON.stringify(result.output), /OPENROUTER_API_KEY/);
    }
    const legacy = { grade: "A", model: "anthropic/claude-haiku-5.5", thinking: "high" };
    writeFileSync(join(dir, "openrouter-models.json"), JSON.stringify({ fetchedAt: Date.now(), data: [{ id: legacy.model, name: "Haiku" }] }));
    for (const row of [legacy, { ...legacy, provider: "openrouter" }]) {
      await f.api.call("settingsPatch", { body: { models: { stack: [row] } } });
      assert.equal(f.factory.state().agent.model.provider, "openrouter");
      assert.match(f.factory.state().warnings.join(" "), /OPENROUTER_API_KEY/);
      assert.doesNotMatch(readFileSync(join(dir, "settings.json"), "utf8"), /"provider"/);
    }
    await f.api.call("authLogout", { params });
    assert.equal(f.factory.auth.isConfigured("openai-codex"), false);
  } finally {
    approve.resolve();
    await f.close();
    if (previous !== undefined) process.env.OPENROUTER_API_KEY = previous;
  }
});

test("factory credential writes serialize even when a refresh awaits a response", async () => {
  const file = join(liveDir(), "auth.json");
  const first = new FileCredentialStore(file);
  const second = new FileCredentialStore(file);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const rotating = first.modify("antigravity", async () => {
    entered.resolve();
    await release.promise;
    return { type: "oauth", access: "new", refresh: "rotated", expires: 3600 };
  });
  await entered.promise;
  const after = second.modify("antigravity", async (cred) => {
    assert.equal(cred?.type === "oauth" && cred.refresh, "rotated");
    return undefined;
  });
  const other = second.modify("openai-codex", async () => ({ type: "oauth", access: "codex", refresh: "codex", expires: 3600 }));
  release.resolve();
  await Promise.all([rotating, after, other]);
  assert.equal((await first.list()).length, 2);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("the running agent can change its own provider and thinking through tsf_settings", async () => {
  const f = await boot();
  try {
    installScriptedFaux(f.factory.catalog.models,
      DEFAULT_STACK.map((row) => ({ id: row.model, name: row.model, contextWindow: 1_000_000 })),
      [(turn) => turn.results.length ? say(turn.results[0].text) : call("tsf_settings", {
        action: "update", model: "A", stack: [{ grade: "A", provider: "openai-codex", model: "gpt-6.2-sol", thinking: "max" }],
      })]);
    const reply = await send(f.api, "Change Workhorse A to the Codex subscription.");
    assert.equal(reply.status, "done");
    assert.match(reply.answer?.text ?? "", /Updated/);
    const state = await f.api.call<FactoryState>("state");
    assert.equal(state.agent.model.provider, "openai-codex");
    assert.equal(state.agent.thinking, "max");
    const agent = await f.factory.agent().conversation.agent(f.factory.durable.ctx);
    assert.equal(agent.model?.modelId, "gpt-6.2-sol");
    assert.equal(agent.thinkingLevel, "max");
  } finally {
    await f.close();
  }
});

test("Codex extra specs carry only their own cost without leaking template tiers", () => {
  const dir = mkdtempSync(join(tmpdir(), "tsf-codex-cost-"));
  dirs.push(dir);
  const catalog = createModelCatalog({ provider: "openrouter", cacheFile: join(dir, "unused"), log: silentLogger });
  const template = catalog.models.getModel("openai-codex", "gpt-6.1-sol");
  assert.ok(template && "tiers" in template.cost, "template model carries tiered pricing");
  const expected = {
    "gpt-6.2-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
    "gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    "gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
    "gpt-5.4": { input: 2.5, output: 15, cacheRead: 0.25, cacheWrite: 0 },
    "gpt-5.4-mini": { input: 0.75, output: 4.5, cacheRead: 0.075, cacheWrite: 0 },
    "gpt-5.3-codex": { input: 1.75, output: 14, cacheRead: 0.175, cacheWrite: 0 },
  };
  for (const [id, cost] of Object.entries(expected)) {
    const model = catalog.models.getModel("openai-codex", id);
    assert.ok(model, `${id} is in the openai-codex catalog`);
    assert.equal("tiers" in model.cost, false, `${id} must not inherit template cost.tiers`);
    assert.deepEqual(model.cost, cost);
  }
});

test("Antigravity post-login refresh failure after reset still re-applies the durable agent against the reset catalog", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tsf-ag-reset-"));
  dirs.push(dir);
  writeFileSync(join(dir, "settings.json"), JSON.stringify({
    agent: { model: "A", thinking: "high" },
    models: { stack: [{ grade: "A", provider: "antigravity", model: "claude-sonnet-5-5", thinking: "high" }] },
  }));
  const f = await boot(dir, "openrouter");
  const dispatcher = getGlobalDispatcher();
  const mock = new MockAgent();
  mock.disableNetConnect();
  mock.enableNetConnect("127.0.0.1:" + new URL(f.url).port);
  setGlobalDispatcher(mock);
  mock.get("https://oauth2.googleapis.com").intercept({ method: "POST", path: "/token" })
    .reply(200, { access_token: "acct1-token", refresh_token: "acct1-refresh", expires_in: 3600 }).times(2);
  mock.get("https://www.googleapis.com").intercept({ path: "/oauth2/v1/userinfo?alt=json" })
    .reply(200, { email: "acct@example.test" }).times(2);
  let failDiscovery = false;
  const fetchImpl = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], opts?: RequestInit) => {
    if (String(url).startsWith(f.url + "/")) return fetchImpl(url, opts);
    if (String(url).endsWith(":loadCodeAssist")) return Response.json({ projectId: "factory-project" });
    if (String(url).endsWith(":fetchAvailableModels")) {
      if (failDiscovery) return new Response("upstream failure", { status: 500 });
      return Response.json({
        models: { "claude-sonnet-5-5": { displayName: "No-think Sonnet", supportsThinking: false, maxTokens: 200_000 } },
      });
    }
    throw new Error("Unexpected request " + new URL(String(url)).pathname);
  });
  const params = { provider: "antigravity" };
  const completeLogin = async (): Promise<AuthLoginStatus | undefined> => {
    const login = await f.api.call<AuthLoginState>("authLogin", { params, body: { method: "browser" } });
    const url = new URL(login.url!);
    const callback = new URL(url.searchParams.get("redirect_uri")!);
    callback.searchParams.set("state", url.searchParams.get("state")!);
    callback.searchParams.set("code", "fixture-code");
    await f.api.call("authCode", { params, body: { code: callback.href } });
    for (let i = 0; i < 100 && f.factory.auth.loginState()?.status === "pending"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return f.factory.auth.loginState()?.status;
  };
  try {
    // First login installs an account catalog where claude-sonnet-5-5 has thinking disabled, clamping durable thinking to "off".
    assert.equal(await completeLogin(), "completed");
    assert.equal((await f.factory.agent().conversation.agent(f.factory.durable.ctx)).thinkingLevel, "off");
    assert.equal(f.factory.catalog.info("gemini-4-hydrogen", "antigravity"), undefined);

    // Second login resets the provider catalog and then fails live discovery; the agent must still be re-applied against the reset catalog.
    failDiscovery = true;
    assert.equal(await completeLogin(), "completed");
    assert.equal(await new FileModelsStore(join(dir, "models-cache.json")).read("antigravity"), undefined);
    assert.ok(f.factory.catalog.info("gemini-4-hydrogen", "antigravity"), "bootstrap catalog was restored");
    assert.equal(
      (await f.factory.agent().conversation.agent(f.factory.durable.ctx)).thinkingLevel,
      "high",
      "durable agent must be re-applied against the reset catalog even when refreshProvider throws",
    );
  } finally {
    await f.close();
    setGlobalDispatcher(dispatcher);
    await mock.close();
  }
});

test("concurrent settings PATCH during a slow catalog refresh is never overwritten by a stale snapshot", async (t) => {
  const dir = liveDir();
  const f = await boot(dir, "openrouter");
  await new FileCredentialStore(join(dir, "auth.json")).modify("antigravity", async () => ({
    type: "oauth",
    access: "factory-token",
    refresh: "factory-refresh",
    expires: Date.now() + 3600_000,
    projectId: "factory-project",
    email: "factory@example.test",
  }));
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fetchImpl = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], opts?: RequestInit) => {
    if (String(url).startsWith(f.url + "/")) return fetchImpl(url, opts);
    if (String(url).endsWith(":fetchAvailableModels")) {
      entered.resolve();
      await release.promise;
      return Response.json({
        models: { "claude-sonnet-5-5-high": { displayName: "Sonnet", supportsThinking: true, maxTokens: 512_000 } },
      });
    }
    throw new Error("Unexpected request " + new URL(String(url)).pathname);
  });
  try {
    const refresh = f.api.call<AuthState>("authRefresh", { params: { provider: "antigravity" } });
    await entered.promise;

    const configured: Array<{ model: unknown; thinkingLevel: unknown }> = [];
    const conv = f.factory.agent().conversation;
    const configureImpl = conv.configure.bind(conv);
    t.mock.method(conv, "configure", async (cfg: Parameters<typeof conv.configure>[0], ctx: Parameters<typeof conv.configure>[1]) => {
      configured.push({ model: cfg.model, thinkingLevel: cfg.thinkingLevel });
      return configureImpl(cfg, ctx);
    });

    const accepted = Promise.withResolvers<void>();
    const stop = f.factory.settings.subscribe(() => accepted.resolve());
    const patched = f.api.call<Settings>("settingsPatch", {
      body: {
        agent: { thinking: "low" },
        models: { stack: [{ grade: "A", provider: "openai-codex", model: "gpt-6.2-sol", thinking: "low" }] },
      },
    });
    await accepted.promise;
    stop();

    release.resolve();
    await Promise.all([refresh, patched]);

    assert.ok(configured.length >= 1, "agent was reconfigured after refresh and patch");
    for (const entry of configured) {
      assert.deepEqual(
        entry.model,
        { provider: "openai-codex", modelId: "gpt-6.2-sol" },
        "catalog refresh must read current settings instead of applying a stale pre-refresh snapshot",
      );
      assert.equal(entry.thinkingLevel, "low");
    }
    const durableAgent = await f.factory.agent().conversation.agent(f.factory.durable.ctx);
    assert.deepEqual(durableAgent.model, { provider: "openai-codex", modelId: "gpt-6.2-sol" });
    assert.equal(durableAgent.thinkingLevel, "low");
  } finally {
    release.resolve();
    await f.close();
  }
});

test("kanban guard blocks mutations outside .worktrees and git push while allowing read-only commands and worktree edits", () => {
  const root = "/repo";
  assert.equal(checkKanbanGuard("write", { path: ".worktrees/fix-scroll/app/page.tsx" }, root), undefined);
  assert.equal(checkKanbanGuard("edit", { path: "/repo/.worktrees/fix-scroll/src/a.ts" }, root), undefined);
  assert.match(checkKanbanGuard("write", { path: "app/page.tsx" }, root) ?? "", /inside \.worktrees/);
  assert.match(checkKanbanGuard("write", { path: ".worktrees/fix-scroll/.env" }, root) ?? "", /\.env/);
  assert.match(checkKanbanGuard("edit", { path: ".tsf/settings.json" }, root) ?? "", /\.tsf/);
  assert.equal(checkKanbanGuard("bash", { command: "cat package.json 2>&1 | head -20" }, root), undefined);
  assert.equal(checkKanbanGuard("bash", { command: "git status -sb && git log -n 5 --oneline" }, root), undefined);
  assert.equal(checkKanbanGuard("bash", { command: "cd .worktrees/fix-scroll && npm run typecheck && git add -A && git commit -m 'fix'" }, root), undefined);
  assert.match(checkKanbanGuard("bash", { command: "cd .worktrees/fix-scroll && git push origin tsf/fix-scroll" }, root) ?? "", /git push is blocked/);
  assert.match(checkKanbanGuard("bash", { command: "git merge tsf/fix-scroll" }, root) ?? "", /main checkout/);
  assert.match(checkKanbanGuard("bash", { command: "npm install left-pad" }, root) ?? "", /installing packages/);
  assert.match(checkKanbanGuard("bash", { command: "echo hi > app/page.tsx" }, root) ?? "", /mutating files/);
  assert.match(checkKanbanGuard("bash", { command: "pkill -f next" }, root) ?? "", /pkill/);
});

test("kanban tickets, proof upload, commit-pinned human gate, tsf.answer tracing, offline pending_deploy and cron gates", async () => {
  let macbookOnline = false;
  let headSha = "1111111111111111111111111111111111111111";
  let buildCalls = 0;
  let deployCalls = 0;
  const executor: DeployExecutor = {
    async probe() {
      return macbookOnline;
    },
    async gitHead() {
      return headSha;
    },
    async merge(_root, opts) {
      if (opts.expectedCommit === "deadbeef0000") {
        throw new TicketError("Branch moved from approved commit deadbeef0.");
      }
      headSha = "2222222222222222222222222222222222222222";
      return { mergedCommit: headSha, pushed: true };
    },
    async build(rootDir) {
      buildCalls++;
      fs.mkdirSync(join(rootDir, "dist", "mac-arm64", "LearnHarness.app"), { recursive: true });
    },
    async deploy() {
      deployCalls++;
      if (!macbookOnline) return { status: "offline", error: "MacBook (macbook) is offline or unreachable over SSH." };
      return { status: "ok", output: "Deployed LearnHarness.app cleanly." };
    },
  };

  const fakeRoot = mkdtempSync(join(tmpdir(), "tsf-fake-root-"));
  dirs.push(fakeRoot);
  const f = await boot(undefined, "faux", executor, fakeRoot);
  try {
    // 1. CRUD + validation (TicketError -> 400) + subtasks + note + proof
    await assert.rejects(f.api.call("ticketCreate", { body: { title: "" } }), (e: TsfError) => e.status === 400);
    const created = await f.api.call<Ticket>("ticketCreate", {
      body: { title: "Fix mobile scroll", description: "Keep scroll anchored on iOS.", priority: "high" },
    });
    assert.equal(created.id, "fix-mobile-scroll");
    assert.equal(created.status, "queue");
    const planned = await f.api.call<Ticket>("ticketUpdate", {
      params: { id: created.id },
      body: { status: "in_progress", plan: [{ text: "Fix anchor hook", done: true }, { text: "Add regression test", done: false }] },
    });
    assert.equal(planned.planDone, 1);
    assert.equal(planned.planTotal, 2);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const withProof = await f.api.call<Ticket>("ticketProof", {
      params: { id: created.id },
      body: { data: `data:image/png;base64,${png}`, caption: "Mobile viewport proof" },
    });
    assert.equal(withProof.proofCount, 1);
    assert.match(withProof.proofs[0].url, /^\/images\/proof-/);

    // 2. Ask human gate -> review, then approve -> tsf.answer trace + transcript attribution
    const asked = f.factory.tickets.askGate(created.id, { question: "Ready to merge & deploy?", commit: "aaaa11112222" });
    assert.equal(asked.status, "review");
    assert.equal(asked.gate?.status, "pending");

    // Work-the-board gate skips while only pending-review ticket exists
    f.factory.cron.start(async (j, at, requestId) => f.factory.agent().sendCron(j, at, requestId));
    f.factory.cron.stop();
    const cursor = f.factory.cron as unknown as { cursor: number };
    const now = Date.now();
    await f.api.call("cronUpdate", { params: { id: WORK_BOARD_JOB_ID }, body: { schedule: "* * * * *", enabled: true } });
    await f.api.call("cronUpdate", { params: { id: DEPLOY_PENDING_JOB_ID }, body: { schedule: "* * * * *", enabled: true } });
    cursor.cursor = now - 61_000;
    await f.factory.cron.tick(now);
    let jobs = await f.api.call<CronStatus[]>("cronList");
    assert.match(jobs.find((j) => j.id === WORK_BOARD_JOB_ID)?.skipped?.reason ?? "", /no actionable tickets/);
    assert.match(jobs.find((j) => j.id === DEPLOY_PENDING_JOB_ID)?.skipped?.reason ?? "", /no tickets awaiting deploy/);

    // Engineer approves via human-only endpoint
    const answered = await f.api.call<{ ticket: Ticket }>("ticketAnswer", {
      params: { id: created.id },
      body: { decision: "approved", note: "Ship it" },
    });
    assert.equal(answered.ticket.gate?.status, "approved");
    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);
    const answerTraces = await f.api.call<TracesPage>("traces", { query: { source: "answer" } });
    assert.equal(answerTraces.runs.length, 1);
    assert.equal(answerTraces.runs[0].label, "Fix mobile scroll");
    const transcript = await (await fetch(`${f.url}/v1/agent/transcript?format=markdown`, { headers: { authorization: `Bearer ${TOKEN}` } })).text();
    assert.match(transcript, /### Answer: Fix mobile scroll/);

    // 3. Merge + build when MacBook is offline -> ticket moves to pending_deploy without losing merge/build
    const offlineOutcome = await f.factory.deploy.mergeAndDeploy(created.id);
    assert.equal(offlineOutcome.status, "pending_deploy");
    assert.equal(buildCalls, 1);
    assert.equal(deployCalls, 1);
    const pendingTicket = await f.api.call<Ticket>("ticketGet", { params: { id: created.id } });
    assert.equal(pendingTicket.status, "pending_deploy");
    assert.equal(pendingTicket.mergedCommit, headSha);

    // 4. deploy-pending cron gate skips while MacBook is offline (0 tokens)
    cursor.cursor = now + 59_000;
    await f.factory.cron.tick(now + 120_000);
    jobs = await f.api.call<CronStatus[]>("cronList");
    assert.match(jobs.find((j) => j.id === DEPLOY_PENDING_JOB_ID)?.skipped?.reason ?? "", /offline/);

    // 5. Add a second pending_deploy ticket, bring MacBook online -> probe updates state, cron gate opens, deployRun closes BOTH
    const t2 = await f.api.call<Ticket>("ticketCreate", { body: { title: "Second fix" } });
    f.factory.tickets.markMergedPendingDeploy(t2.id, headSha, "MacBook offline");
    macbookOnline = true;
    const probed = await f.api.call<DeployTargetStatus>("deployStatus", { query: { probe: "1" } });
    assert.equal(probed.reachable, true);
    assert.equal(probed.pendingCount, 2);

    const deployRes = await f.api.call<{ status: string; deployedTicketIds: string[] }>("deployRun", { body: {} });
    assert.equal(deployRes.status, "deployed");
    assert.deepEqual(deployRes.deployedTicketIds.sort(), ["fix-mobile-scroll", "second-fix"]);
    assert.equal(buildCalls, 1, "reuses fresh build when HEAD already matches dist/mac-arm64/LearnHarness.app");
    await f.api.call("deployRun", { body: { forceRebuild: true } });
    assert.equal(buildCalls, 2, "forceRebuild triggers a fresh build");
    const list = await f.api.call<TicketMeta[]>("ticketList");
    assert.ok(list.every((t) => t.status === "done" && t.deployedCommit === headSha));

    // 6. Commit-pinned merge refuses when branch moved since approval
    const t3 = await f.api.call<Ticket>("ticketCreate", { body: { title: "Pinned test" } });
    f.factory.tickets.askGate(t3.id, { question: "Merge?", commit: "deadbeef0000" });
    f.factory.tickets.answerGate(t3.id, "approved");
    await assert.rejects(f.factory.deploy.mergeAndDeploy(t3.id), (e: Error) => e.name === "TicketError" && /Branch moved/.test(e.message));

    // 7. Kanban settings validation + hand-edit preservation
    const updatedCfg = await f.api.call<Settings>("settingsPatch", { body: { kanban: { probeIntervalSec: 30, pushOnMerge: false } } });
    assert.equal(updatedCfg.kanban.probeIntervalSec, 30);
    assert.equal(updatedCfg.kanban.pushOnMerge, false);
    await assert.rejects(f.api.call("settingsPatch", { body: { kanban: { probeIntervalSec: 5 } } }), (e: TsfError) => e.status === 400);
  } finally {
    await f.close();
  }
});

test("mergePinnedCommit allows live unstaged edits in .tsf/settings.json while blocking other dirty tracked files", async () => {
  const repo = mkdtempSync(join(tmpdir(), "tsf-wt-merge-"));
  dirs.push(repo);
  fs.mkdirSync(join(repo, ".tsf"), { recursive: true });
  writeFileSync(join(repo, ".tsf", "settings.json"), '{"name":"Test"}\n');
  writeFileSync(join(repo, "app.ts"), "export const v = 1;\n");
  await git(repo, ["init", "-b", "main-fork"]);
  await git(repo, ["config", "user.email", "test@example.com"]);
  await git(repo, ["config", "user.name", "Test"]);
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "init"]);

  const wt = await createWorktree(repo, "main-fork", "ui-fix");
  writeFileSync(join(wt.path, "app.ts"), "export const v = 2;\n");
  await git(wt.path, ["add", "app.ts"]);
  await git(wt.path, ["commit", "-m", "bump v"]);
  const ticketHead = await git(wt.path, ["rev-parse", "HEAD"]);

  // Live unstaged edit in .tsf/settings.json (like switching model grade in UI) must not block merge.
  writeFileSync(join(repo, ".tsf", "settings.json"), '{"name":"Test","model":"S+"}\n');
  // Unrelated dirty tracked file must still block merge.
  writeFileSync(join(repo, "app.ts"), "export const v = 999;\n");
  await assert.rejects(
    mergePinnedCommit(repo, {
      baseBranch: "main-fork",
      remote: "origin",
      pushOnMerge: false,
      ticketId: "ui-fix",
      ticketTitle: "UI fix",
      expectedCommit: ticketHead,
    }),
    (e: Error) => e.name === "TicketError" && /app\.ts/.test(e.message),
  );

  // Restore app.ts while keeping .tsf/settings.json dirty -> merge succeeds and keeps settings.json intact.
  await git(repo, ["checkout", "--", "app.ts"]);
  const res = await mergePinnedCommit(repo, {
    baseBranch: "main-fork",
    remote: "origin",
    pushOnMerge: false,
    ticketId: "ui-fix",
    ticketTitle: "UI fix",
    expectedCommit: ticketHead,
  });
  assert.match(res.mergedCommit, /^[0-9a-f]{40}$/);
  assert.equal(readFileSync(join(repo, "app.ts"), "utf8"), "export const v = 2;\n");
  assert.equal(readFileSync(join(repo, ".tsf", "settings.json"), "utf8"), '{"name":"Test","model":"S+"}\n');
});
