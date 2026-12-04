// The factory end to end on the faux model: free, offline, deterministic. Each test opens a real server on a random port
// over a temp data dir and settings file, and talks to it through the same HTTP API the browser and the CLI use.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { DEFAULT_STACK, TsfClient, TsfError, type CronStatus, type CustomTheme, type FactoryState, type PromptInfo, type SendResult, type UploadResult, type Folder, type Page, type PageTree, type Settings, type Snippet, type TracesPage } from "@tsf/shared";
import { loadConfig } from "../src/config.ts";
import { openFactory, type Factory } from "../src/factory/factory.ts";
import { createHttpApp } from "../src/http/app.ts";
import { createModelCatalog, loadPrompt, MAX_OUTPUT_TOKENS, nestHeadings, silentLogger } from "#durable";

const TOKEN = "test-token-0123456789-abcdefghijkl";
const SETTINGS = join(import.meta.dirname, "../../../settings.json");
const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

async function boot(dir?: string) {
  const data = dir ?? mkdtempSync(join(tmpdir(), "tsf-test-"));
  if (!dir) {
    dirs.push(data);
    copyFileSync(SETTINGS, join(data, "settings.json"));
  }
  const cfg = loadConfig({
    TSF_PROVIDER: "faux",
    TSF_DATA_DIR: data,
    TSF_SETTINGS: join(data, "settings.json"),
    TSF_TOKEN: TOKEN,
    TSF_ENV_FILE: "none",
    TSF_CLIENT_DIR: join(data, "no-client"),
  });
  const factory = await openFactory(cfg, silentLogger, { cron: false });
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
    assert.deepEqual((await navBars()).pages.map((n) => n.id), ["spacer", "unselect", "newFolder"], "the list's buttons by default");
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

test("models: every stack model asks OpenRouter for at most 64K output tokens, so a capped key is not reserved for a model's whole limit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tsf-test-"));
  try {
    // OpenRouter's live list, cached and fresh so nothing is fetched, with every stack model offering close to 1M output tokens.
    const ids = [...DEFAULT_STACK.map((s) => s.model), "test/huge-output"];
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
    assert.deepEqual(info.sections.map((s) => s.key), ["factory", "pages", "images", "tsf"]);
    assert.match(info.rendered, /a Tiny Software Factory/);
    assert.ok(!info.rendered.includes("{{"), "variables are filled in");
    await assert.rejects(f.api.call("promptSet", { body: { template: "Hello {{nope}}" } }), (e: TsfError) => e.status === 400);
    const next = await f.api.call<PromptInfo>("promptSet", { body: { template: `${original}\nAlways answer in English.\n` } });
    assert.match(next.rendered, /Always answer in English/);
    const snippet = await f.api.call<Snippet>("snippetCreate", { body: { title: "Release rules", text: "Never tag a release on a Friday in {{time_zone}}." } });
    assert.equal(snippet.id, "release-rules");
    let info2 = await f.api.call<PromptInfo>("promptGet");
    assert.deepEqual(info2.sections.map((s) => s.key), ["factory", "snippet:release-rules", "pages", "images", "tsf"]);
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
