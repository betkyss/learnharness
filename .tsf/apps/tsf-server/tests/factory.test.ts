// The factory end to end on the faux model: free, offline, deterministic. Each test opens a real server on a random port
// over a temp data dir and settings file, and talks to it through the same HTTP API the browser and the CLI use.
import assert from "node:assert/strict";
import fs, { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import {
  DEFAULT_STACK,
  ROUTES,
  isTeamRoute,
  TsfClient,
  TsfError,
  type AuthLoginState,
  type AuthLoginStatus,
  type AuthState,
  type CronStatus,
  type CustomTheme,
  type FactoryState,
  type PromptInfo,
  type SendResult,
  type UploadResult,
  type Folder,
  type Page,
  type ProviderTestResult,
  type PageTree,
  type Settings,
  type Snippet,
  type TracesPage,
} from "@tsf/shared";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { imageCreateTool } from "../harness_engineering/images/tools/image-create.ts";
import { imageEditTool } from "../harness_engineering/images/tools/image-edit.ts";
import { settingsTool } from "../harness_engineering/tsf/tools/settings.ts";
import type { Factory } from "../src/factory/factory.ts";
import { routes } from "../src/http/routes.ts";
import type { StreamHub } from "../src/http/sse.ts";
import {
  FileCredentialStore,
  FileModelsStore,
  MAX_OUTPUT_TOKENS,
  call,
  createModelCatalog,
  installScriptedFaux,
  loadPrompt,
  nestHeadings,
  say,
  silentLogger,
} from "#durable";
import { TOKEN, boot, inOrder, send, tempDir, templateDefaults } from "./boot.ts";

const toolNames = async (factory: Factory) => (await factory.agent().conversation.agent(factory.durable.ctx)).tools.map((t) => t.name);

test("every route in ROUTES has a handler, so mounting the app never passes express an undefined", () => {
  const handlers = routes({} as Factory, {} as StreamHub);
  assert.deepEqual(Object.keys(handlers).sort(), Object.keys(ROUTES).filter((id) => !isTeamRoute(id as keyof typeof ROUTES)).sort());
});

// Give the provider fixtures a private member directory and a full team around it.
function providerDir(prefix: string) {
  const root = tempDir(prefix);
  const dir = join(root, "members", "member-1");
  // No network access for the remaining members when a test uses a real provider with mocked HTTP.
  for (const id of ["lead", "member-1", "member-2", "member-3"]) {
    const member = join(root, "members", id);
    fs.mkdirSync(member, { recursive: true });
    writeFileSync(join(member, "openrouter-models.json"), JSON.stringify({
      fetchedAt: Date.now(), data: DEFAULT_STACK.map(({ model }) => ({ id: model, name: model })),
    }));
  }
  writeFileSync(join(root, "settings.json"), "{}");
  return dir;
}
const bootProvider = (dir: string) => boot(join(dir, "../.."), { provider: "openrouter", fresh: true });

test("a relay from settings.json is probed, tested, and refused in the stack when it is not a chat relay", async (t) => {
  const dir = providerDir("tsf-relay-test-");
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      agent: { model: "S" },
      models: { stack: [{ grade: "S", provider: "antigravity", model: "gemini-4-hydrogen", thinking: "xhigh" }] },
      providers: [
        { id: "codekey", name: "Code Key", api: "openai-completions", baseUrl: "https://codekey.test/v1", apiKeyEnv: "CODEKEY_API_KEY" },
        { id: "siteonly", name: "Site Only", api: "openai-completions", baseUrl: "https://site.test/v1", apiKeyEnv: "SITE_API_KEY" },
      ],
    }),
  );
  process.env.CODEKEY_API_KEY = "sk-test";
  process.env.SITE_API_KEY = "sk-site";
  const fetchImpl = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], opts?: RequestInit) => {
    const href = String(url);
    if (href.startsWith("http://127.0.0.1:")) return fetchImpl(url, opts);
    if (href === "https://codekey.test/v1/models") return Response.json({ data: [{ id: "claude-sonnet-4-5" }] });
    if (href === "https://codekey.test/v1/chat/completions") return Response.json({ choices: [{ message: { role: "assistant", content: "pong" } }] });
    if (href === "https://site.test/v1/models") return new Response("<!doctype html><html><body>a website</body></html>", { headers: { "content-type": "text/html" } });
    if (href === "https://site.test/v1/chat/completions") return new Response("not found", { status: 404 });
    throw new Error("Unexpected request " + href);
  });
  const f = await bootProvider(dir);
  try {
    // The probe runs off the boot path; the API's auth status shows it as soon as it lands.
    const settled = async (): Promise<AuthState> => {
      for (let i = 0; i < 100; i++) {
        const auth = await f.api.call<AuthState>("authStatus");
        const ok = auth.providers.find((p) => p.id === "codekey")?.status === "ok";
        const notChat = auth.providers.find((p) => p.id === "siteonly")?.status === "not_chat";
        if (ok && notChat) return auth;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error("the relay probes never settled: " + JSON.stringify((await f.api.call<AuthState>("authStatus")).providers.map((p) => [p.id, p.status])));
    };
    const auth = await settled();
    const codekey = auth.providers.find((p) => p.id === "codekey");
    assert.equal(codekey?.keyEnv, "CODEKEY_API_KEY");
    assert.deepEqual(codekey?.models?.map((m) => m.id), ["claude-sonnet-4-5"], "discovery filled the picker");
    assert.match(auth.providers.find((p) => p.id === "siteonly")?.reason ?? "", /not a chat relay|website/i);

    const result = await f.api.call<ProviderTestResult>("authTest", { params: { provider: "codekey" } });
    assert.equal(result.status, "ok");
    assert.equal(result.model, "claude-sonnet-4-5");

    const stack = [
      { grade: "S", provider: "antigravity", model: "gemini-4-hydrogen", thinking: "xhigh" },
      { grade: "C", provider: "codekey", model: "claude-sonnet-4-5", thinking: "high" },
    ] as Settings["models"]["stack"];
    const next = await f.api.call<Settings>("settingsPatch", { body: { models: { stack } } });
    assert.equal(next.models.stack.find((r) => r.grade === "C")?.provider, "codekey");

    await assert.rejects(
      f.api.call("settingsPatch", { body: { models: { stack: stack.map((r) => (r.grade === "C" ? { ...r, provider: "siteonly" } : r)) } } }),
      (e: TsfError) => e.status === 400 && /not a chat relay/i.test(e.message),
      "a provider with no chat route cannot run a grade",
    );
  } finally {
    delete process.env.CODEKEY_API_KEY;
    delete process.env.SITE_API_KEY;
    await f.close();
  }
});

test("relay background discovery respects PI_OFFLINE and re-applies the active agent once metadata lands", async (t) => {
  const dir = providerDir("tsf-relay-offline-");
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      agent: { model: "S", thinking: "high" },
      models: { stack: [{ grade: "S", provider: "codekey", model: "custom-no-think", thinking: "high" }] },
      providers: [{ id: "codekey", name: "Code Key", api: "openai-completions", baseUrl: "https://codekey.test/v1", apiKeyEnv: "CODEKEY_API_KEY" }],
    }),
  );
  const prevKey = process.env.CODEKEY_API_KEY;
  const prevOffline = process.env.PI_OFFLINE;
  process.env.CODEKEY_API_KEY = "sk-test";
  process.env.PI_OFFLINE = "1";
  const fetchImpl = globalThis.fetch;
  let relayHits = 0;
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], opts?: RequestInit) => {
    const href = String(url);
    if (href.startsWith("http://127.0.0.1:")) return fetchImpl(url, opts);
    relayHits++;
    if (href === "https://codekey.test/v1/models") return Response.json({ data: [{ id: "custom-no-think" }] });
    if (href === "https://codekey.test/v1/chat/completions") return new Response("unauthorized", { status: 401 });
    throw new Error("Unexpected request " + href);
  });
  const offline = await bootProvider(dir);
  try {
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(relayHits, 0, "PI_OFFLINE skips background relay discovery");
  } finally {
    await offline.close();
  }

  delete process.env.PI_OFFLINE;
  const online = await bootProvider(dir);
  try {
    for (let i = 0; i < 100; i++) {
      const s = await online.api.call<FactoryState>("state");
      if (s.providers.find((p) => p.id === "codekey")?.status === "ok" && s.agent.thinking === "off") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const s = await online.api.call<FactoryState>("state");
    assert.equal(s.providers.find((p) => p.id === "codekey")?.status, "ok");
    assert.equal(s.agent.thinking, "off", "background discovery re-applies agent thinking once non-reasoning metadata lands");
  } finally {
    if (prevKey === undefined) delete process.env.CODEKEY_API_KEY;
    else process.env.CODEKEY_API_KEY = prevKey;
    if (prevOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = prevOffline;
    await online.close();
  }
});

test("relay key HTTP API saves only to auth.json, never settings.json or responses, and powers probe and test", async (t) => {
  const dir = providerDir("tsf-relay-key-api-");
  const secret = "sk-http-stored-secret-424242";
  const fetchImpl = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], opts?: RequestInit) => {
    const href = String(url);
    if (href.startsWith("http://127.0.0.1:")) return fetchImpl(url, opts);
    const headers = new Headers(opts?.headers);
    const authHeader = headers.get("authorization") ?? "";
    if (href === "https://stored.test/v1/models") {
      if (authHeader === `Bearer ${secret}`) return Response.json({ data: [{ id: "claude-sonnet-4-5" }] });
      return new Response("unauthorized", { status: 401 });
    }
    if (href === "https://stored.test/v1/chat/completions") {
      if (authHeader === `Bearer ${secret}`)
        return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
      return new Response("unauthorized", { status: 401 });
    }
    return new Response("not found", { status: 404 });
  });

  const f = await bootProvider(dir);
  try {
    // 1. Add relay without apiKeyEnv via settings PATCH.
    await f.api.call<Settings>("settingsPatch", {
      body: {
        providers: [{ id: "storedrelay", name: "Stored Relay", api: "openai-completions", baseUrl: "https://stored.test/v1" }],
      },
    });
    const stateBefore = await f.api.call<FactoryState>("state");
    assert.equal(stateBefore.providers.find((p) => p.id === "storedrelay")?.isRelay, true);
    assert.equal(stateBefore.providers.find((p) => p.id === "storedrelay")?.hasStoredKey, undefined);

    // 2. Save key via PUT /v1/auth/:provider/key.
    const setRes = await f.api.call<AuthState>("authKeySet", {
      params: { provider: "storedrelay" },
      body: { key: secret },
    });
    assert.equal(JSON.stringify(setRes).includes(secret), false, "authKeySet response must never contain the key");
    const entry = setRes.providers.find((p) => p.id === "storedrelay");
    assert.equal(entry?.configured, true);
    assert.equal(entry?.hasStoredKey, true);
    for (const sibling of [f.root, f.client("member-2")]) {
      const other = await sibling.call<AuthState>("authStatus");
      assert.ok(!other.providers.some((p) => p.id === "storedrelay"));
    }
    assert.equal(entry?.source, "auth.json");

    // Verify disk files: key in .data/auth.json, NEVER in settings.json.
    const settingsDisk = readFileSync(join(dir, "settings.json"), "utf8");
    assert.equal(settingsDisk.includes(secret), false, "settings.json must never contain the key");
    const authDisk = readFileSync(join(dir, "auth.json"), "utf8");
    assert.equal(authDisk.includes(secret), true, "auth.json must store the key");

    // 3. Refresh and test using the stored key.
    const refreshed = await f.api.call<AuthState>("authRefresh", { params: { provider: "storedrelay" } });
    const refreshedEntry = refreshed.providers.find((p) => p.id === "storedrelay");
    assert.equal(refreshedEntry?.status, "ok");
    assert.deepEqual(refreshedEntry?.models?.map((m) => m.id), ["claude-sonnet-4-5"]);

    const testRes = await f.api.call<ProviderTestResult>("authTest", { params: { provider: "storedrelay" } });
    assert.equal(testRes.ok, true);
    assert.equal(testRes.status, "ok");
    assert.equal(JSON.stringify(testRes).includes(secret), false);

    // 4. Delete key via DELETE /v1/auth/:provider/key.
    const delRes = await f.api.call<AuthState>("authKeyDelete", { params: { provider: "storedrelay" } });
    const afterDel = delRes.providers.find((p) => p.id === "storedrelay");
    assert.equal(afterDel?.configured, false);
    assert.equal(afterDel?.hasStoredKey, undefined);
    const authAfter = readFileSync(join(dir, "auth.json"), "utf8");
    assert.equal(authAfter.includes(secret), false, "deleted key must be removed from auth.json");
  } finally {
    await f.close();
  }
});

test("the API needs the token, and the browser trades it for a session cookie", async () => {
  const f = await boot();
  try {
    assert.equal((await new TsfClient(f.url).call<{ ok: boolean }>("health")).ok, true);
    await assert.rejects(new TsfClient(f.url).call("state"), (e: TsfError) => e.status === 401);
    await assert.rejects(new TsfClient(f.url, "wrong").call("state"), (e: TsfError) => e.status === 401);
    const login = await fetch(`${f.url}/auth?token=${TOKEN}`, { redirect: "manual" });
    assert.equal(login.status, 302);
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    assert.match(cookie, /^tsf_session_[0-9a-f]{8}=/, "named per factory, so two factories on one host keep their own");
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
    const text = `data:text/plain;base64,${Buffer.from("not an image").toString("base64")}`;
    await assert.rejects(f.api.call("upload", { body: { data: text } }), (e: TsfError) => e.status === 400 && /png, jpg, webp and gif/.test(e.message));
    await assert.rejects(f.api.call("send", { body: { content: "x", images: ["../token"] } }), (e: TsfError) => e.status === 400);
    await assert.rejects(f.api.call("send", { body: { content: "x", images: ["chat-0000000000000000.png"] } }), (e: TsfError) => e.status === 400 && /No uploaded image/.test(e.message));
    assert.equal((await f.api.call<SendResult>("send", { body: { content: "What is in this picture?", images: [up.file], waitMs: 10_000 } })).status, "done");
    assert.equal((await f.api.call<SendResult>("send", { body: { content: "", images: [up.file], waitMs: 10_000 } })).status, "done", "images alone are a message");
    const transcript = await (await fetch(`${f.api.baseUrl}/v1/agent/transcript?format=markdown`, { headers: { authorization: `Bearer ${TOKEN}` } })).text();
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
  const text = loadPrompt(agents, "factory", "USER_PROMPT_cron.md", { name: "Pulse", description: "Every 5 minutes", time: "now", prompt: nestHeadings(job) });
  assert.match(text, /^# Scheduled Run: Pulse$/m);
  assert.match(text, /^## Job\n\n### Purpose$/m);
  assert.match(text, /^## not a heading$/m, "headings inside a code fence stay as written");
  assert.equal(text.match(/^## Definition Of Done$/gm)?.length, 1, "one Definition Of Done at the top level");
  assert.match(text, /^### Definition Of Done$/m, "the job's own, nested");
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
    const now = Date.now();
    (f.factory.cron as unknown as { cursor: number }).cursor = now - 61_000;
    await f.factory.cron.tick(now);
    (f.factory.cron as unknown as { cursor: number }).cursor = now - 61_000;
    await f.factory.cron.tick(now);
    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);
    jobs = await f.api.call<CronStatus[]>("cronList");
    assert.equal(jobs.find((j) => j.id === "faux-check")?.lastRun?.status, "sent");
    const traces = await f.api.call<TracesPage>("traces", { query: { source: "cron" } });
    assert.equal(traces.runs.length, 1, "the same due time ran once");
    assert.equal(traces.runs[0].label, "Faux check");
    assert.equal(traces.runs[0].status, "done");
    const transcript = await (await fetch(`${f.api.baseUrl}/v1/agent/transcript?format=markdown`, { headers: { authorization: `Bearer ${TOKEN}` } })).text();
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
  // The Empty Factory's member: every extension installed, whatever this factory's members install.
  const f = await boot(undefined, { fresh: true });
  try {
    await templateDefaults(f);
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
    const file = JSON.parse(readFileSync(f.settingsFile, "utf8")) as Settings;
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
    assert.deepEqual((await navBars()).pages.filter((n) => n.visible).map((n) => n.id), ["spacer", "unselect", "newFolder"], "the list's buttons by default");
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
    // OpenRouter's live list, cached and fresh so nothing is fetched, with every OpenRouter stack model offering close to 1M output tokens.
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
  const f = await boot(undefined, { fresh: true });
  const file = f.missionFile;
  const original = readFileSync(file, "utf8");
  try {
    // The test copies the live settings.json: start without the engineer's snippets, every extension on.
    for (const s of (await f.api.call<Settings>("settingsGet")).snippets) await f.api.call("snippetDelete", { params: { id: s.id } });
    await templateDefaults(f);
    const info = await f.api.call<PromptInfo>("promptGet");
    const keys = info.sections.map((s) => s.key);
    assert.ok(inOrder(keys, ["factory", "identity", "pages", "images", "preferences", "subagents", "jobs", "classifier", "tsf"]), keys.join(", "));
    assert.match(info.rendered, /a Tiny Software Factory/);
    assert.ok(!info.rendered.includes("{{"), "variables are filled in");
    await assert.rejects(f.api.call("promptSet", { body: { template: "Hello {{nope}}" } }), (e: TsfError) => e.status === 400);
    const next = await f.api.call<PromptInfo>("promptSet", { body: { template: `${original}\nAlways answer in English.\n` } });
    assert.match(next.rendered, /Always answer in English/);
    const snippet = await f.api.call<Snippet>("snippetCreate", { body: { title: "Release rules", text: "Never tag a release on a Friday in {{time_zone}}." } });
    assert.equal(snippet.id, "release-rules");
    let info2 = await f.api.call<PromptInfo>("promptGet");
    const keys2 = info2.sections.map((s) => s.key);
    assert.ok(inOrder(keys2, ["factory", "snippet:release-rules", "identity", "pages", "images", "preferences", "subagents", "jobs", "classifier", "tsf"]), keys2.join(", "));
    assert.deepEqual(info2.sections.slice(0, 3).map((s) => [s.kind, s.source]), [["custom", "System prompt"], ["custom", "Snippet: Release rules"], ["extension", "Agent identity"]]);
    assert.equal(info2.sections.find((s) => s.key === "pages")?.origin, "apps/tsf-server/harness_engineering/pages/prompt.md");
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
    const path = f.settingsFile;
    // A factory made by init starts from {}, so the file may have no cron list yet.
    const settings = JSON.parse(readFileSync(path, "utf8")) as Partial<Settings>;
    settings.cron = [...(settings.cron ?? []), { id: "hand-made", name: "Hand made", schedule: "0 * * * *", prompt: "Say hi.", enabled: false }];
    writeFileSync(path, JSON.stringify(settings, null, 2));
    // The theme is the team's: a hand edit of the team settings' look reaches every member.
    const teamFile = join(f.data, "settings.json");
    const team = JSON.parse(readFileSync(teamFile, "utf8")) as { look?: Record<string, unknown> };
    writeFileSync(teamFile, JSON.stringify({ ...team, look: { ...team.look, theme: "paper" } }, null, 2));
    // The watcher waits 200 ms after the last change; a loaded machine (the whole suite at once) takes longer, so poll.
    const until = async (done: (s: FactoryState) => boolean): Promise<FactoryState> => {
      let state = await f.api.call<FactoryState>("state");
      for (let i = 0; i < 100 && !done(state); i++) {
        await new Promise((r) => setTimeout(r, 100));
        state = await f.api.call<FactoryState>("state");
      }
      return state;
    };
    let state = await until((s) => s.settings.theme === "paper" && s.cron.some((j) => j.id === "hand-made"));
    assert.equal(state.settings.theme, "paper");
    assert.ok(state.cron.some((j) => j.id === "hand-made"));
    writeFileSync(path, "{ not json");
    state = await until((s) => s.warnings.some((w) => /not valid JSON/.test(w)));
    assert.ok(state.warnings.some((w) => /not valid JSON/.test(w)));
  } finally {
    await f.close();
  }
});

function liveDir() {
  const dir = providerDir("tsf-live-test-");
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      agent: { model: "S", thinking: "xhigh" },
      toolSummary: { model: "S" },
      models: { stack: [{ grade: "S", provider: "antigravity", model: "gemini-4-hydrogen", thinking: "xhigh" }] },
    }),
  );
  return dir;
}

test("settings PATCH waits for slow discovery and commits concurrent provider switches in order", async (t) => {
  const f = await bootProvider(liveDir());
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fetchImpl = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], opts?: RequestInit) => {
    if (String(url) !== "https://openrouter.ai/api/v1/models") return fetchImpl(url, opts);
    entered.resolve();
    await release.promise;
    return Response.json({ data: [{ id: "test/slow", name: "Slow catalog lookup" }] });
  });
  const switchTo = (model: string, provider?: string) =>
    f.api.call("settingsPatch", {
      body: { models: { stack: [{ grade: "S", model, provider, thinking: "high" }] } },
    });
  try {
    let responded = false;
    const slow = switchTo("test/slow").then(() => {
      responded = true;
    });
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
      provider: "openai-codex",
      modelId: "gpt-6.2-sol",
    });
  } finally {
    release.resolve();
    await f.close();
  }
});

test("Antigravity OAuth discovers the account catalog, tsf_settings refreshes it, and logout clears it", async (t) => {
  const dir = liveDir();
  const f = await bootProvider(dir);
  const dispatcher = getGlobalDispatcher();
  const mock = new MockAgent();
  mock.disableNetConnect();
  mock.enableNetConnect("127.0.0.1:" + new URL(f.url).port);
  setGlobalDispatcher(mock);
  mock
    .get("https://oauth2.googleapis.com")
    .intercept({ method: "POST", path: "/token" })
    .reply(200, { access_token: "account-token", refresh_token: "account-refresh", expires_in: 3600 });
  mock
    .get("https://www.googleapis.com")
    .intercept({ path: "/oauth2/v1/userinfo?alt=json" })
    .reply(200, { email: "factory@example.test" });
  let discovered = "claude-sonnet-5-5-high";
  const fetchImpl = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], opts?: RequestInit) => {
    if (String(url).startsWith(f.url + "/")) return fetchImpl(url, opts);
    if (String(url).endsWith(":loadCodeAssist")) return Response.json({ projectId: "factory-project" });
    if (String(url).endsWith(":fetchAvailableModels"))
      return Response.json({
        models: {
          [discovered]: { displayName: "Factory model", supportsThinking: true, maxTokens: 512_000 },
        },
      });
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
    assert.deepEqual(
      agy.models?.map((m) => m.id),
      ["claude-sonnet-5-5"],
    );
    assert.equal(f.factory.state().agent.model.available, false);
    assert.match(f.factory.state().warnings.join(" "), /SOTA S is unavailable on Google Antigravity/);
    assert.equal(statSync(join(dir, "auth.json")).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, "models-cache.json")).mode & 0o777, 0o600);

    const other = createModelCatalog({ provider: "openrouter", cacheFile: join(dir, "unused"), log: silentLogger });
    assert.ok(other.info("gemini-4-neon", "antigravity"));
    assert.equal(f.factory.catalog.info("gemini-4-neon", "antigravity"), undefined);
    const restored = createModelCatalog({
      provider: "openrouter",
      cacheFile: join(dir, "unused"),
      modelsStore: new FileModelsStore(join(dir, "models-cache.json")),
      log: silentLogger,
    });
    await restored.refreshProvider("antigravity", { allowNetwork: false });
    assert.deepEqual(await restored.ensure([{ provider: "antigravity", model: "gemini-4-neon" }]), ["gemini-4-neon"]);
    assert.deepEqual(
      restored.providerModels("antigravity").map((m) => m.id),
      ["claude-sonnet-5-5"],
    );

    const read = JSON.stringify((await run({ action: "read" })).output);
    assert.match(read, /openai-codex: configured=false.*gpt-6.2-sol/);
    assert.match(read, /antigravity: configured=true, source=Google \(factory@example.test\), models=claude-sonnet-5-5/);
    discovered = "gemini-4-neon-xhigh";
    assert.ok(!(await run({ action: "update", refresh_provider: "antigravity" })).isError);
    assert.deepEqual(
      f.factory.catalog.providerModels("antigravity").map((m) => m.id),
      ["gemini-4-neon"],
    );
    await run({ action: "update", model: "S", stack: [{ grade: "S", provider: "openai-codex", model: "gpt-6.2-sol", thinking: "max" }] });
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
    const message = await provider
      .streamSimple(model, normalizeContext({ messages: [{ role: "user", content: "fixture", timestamp: 0 }] }), {
        apiKey: JSON.stringify({ token: "factory-token", projectId: "p-test" }),
      })
      .result();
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
  const f = await bootProvider(dir);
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
      return Response.json({
        access_token: `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.test`,
        refresh_token: "fixture",
        expires_in: 3600,
      });
    }
    throw new Error("Unexpected request " + new URL(String(url)).pathname);
  });
  const params = { provider: "openai-codex" };
  try {
    const codex = (await f.api.call<AuthState>("authStatus")).providers.find((p) => p.id === params.provider);
    assert.equal(codex?.models?.[0]?.id, "gpt-6.3-astra");
    assert.equal(codex?.models?.[0]?.name, "GPT-6.3 Astra");
    await f.api.call("settingsPatch", { body: { models: { stack: [{ grade: "S", ...params, model: "gpt-6.3-astra", thinking: "xhigh" }] } } });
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
    const agent = await f.factory.agent().conversation.agent(f.factory.durable.ctx);
    assert.deepEqual(agent.model, { ...params, modelId: "gpt-6.3-astra" });
    assert.equal(agent.thinkingLevel, "xhigh");
    const create = await imageCreateTool(f.factory).execute({ prompt: "fixture" }, {} as never, f.factory.durable.ctx);
    const edit = await imageEditTool(f.factory).execute({ prompt: "fixture", images: ["unused.png"] }, {} as never, f.factory.durable.ctx);
    for (const result of [create, edit]) {
      assert.equal(result.isError, true);
      assert.match(JSON.stringify(result.output), /OPENROUTER_API_KEY/);
    }
    const legacy = { grade: "S", model: "anthropic/claude-haiku-5.5", thinking: "high" };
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
  const f = await boot(undefined, { fresh: true });
  try {
    // Register the new id up front so the faux catalog keeps our custom script on the second turn.
    const extra = "gpt-6.2-sol";
    await f.factory.catalog.ensure([{ provider: "openai-codex", model: extra }]);
    installScriptedFaux(
      f.factory.catalog.models,
      [...DEFAULT_STACK, { model: extra }].map((row) => ({ id: row.model, name: row.model, contextWindow: 1_000_000 })),
      [
        (turn) =>
          turn.results.length
            ? say(turn.results[0].text)
            : call("tsf_settings", {
                action: "update",
                model: "A",
                stack: [{ grade: "A", provider: "openai-codex", model: "gpt-6.2-sol", thinking: "max" }],
              }),
      ],
    );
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
  const dir = tempDir("tsf-codex-cost-");
  const catalog = createModelCatalog({ provider: "openrouter", cacheFile: join(dir, "unused"), log: silentLogger });
  const template = catalog.models.getModel("openai-codex", "gpt-6.1-sol");
  assert.ok(template && "tiers" in template.cost, "template model carries tiered pricing");
  const expected = {
    "gpt-6.3-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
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
  const dir = providerDir("tsf-ag-reset-");
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      agent: { model: "S", thinking: "high" },
      toolSummary: { model: "S" },
      models: { stack: [{ grade: "S", provider: "antigravity", model: "claude-sonnet-5-5", thinking: "high" }] },
    }),
  );
  const f = await bootProvider(dir);
  const dispatcher = getGlobalDispatcher();
  const mock = new MockAgent();
  mock.disableNetConnect();
  mock.enableNetConnect("127.0.0.1:" + new URL(f.url).port);
  setGlobalDispatcher(mock);
  mock
    .get("https://oauth2.googleapis.com")
    .intercept({ method: "POST", path: "/token" })
    .reply(200, { access_token: "acct1-token", refresh_token: "acct1-refresh", expires_in: 3600 })
    .times(2);
  mock
    .get("https://www.googleapis.com")
    .intercept({ path: "/oauth2/v1/userinfo?alt=json" })
    .reply(200, { email: "acct@example.test" })
    .times(2);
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
  const f = await bootProvider(dir);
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
        models: { stack: [{ grade: "S", provider: "openai-codex", model: "gpt-6.2-sol", thinking: "low" }] },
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

test("openrouterProvider pins OpenRouter endpoints, rejects non-OpenRouter rows, and drops on provider change", async () => {
  const dir = providerDir("tsf-or-pin-");
  writeFileSync(
    join(dir, "openrouter-models.json"),
    JSON.stringify({
      fetchedAt: Date.now(),
      data: [{ id: "anthropic/claude-haiku-5.5", name: "Haiku", context_length: 200_000, supported_parameters: ["reasoning"] }],
    }),
  );
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      agent: { model: "S", thinking: "high" },
      toolSummary: { model: "S" },
      models: {
        stack: [
          { grade: "S", model: "anthropic/claude-haiku-5.5", thinking: "high", openrouterProvider: "azure/eu" },
          { grade: "A", provider: "openai-codex", model: "gpt-6.2-sol", thinking: "high" },
        ],
      },
    }),
  );
  const f = await bootProvider(dir);
  const tool = settingsTool(f.factory);
  const run = (args: Parameters<typeof tool.execute>[0]) => tool.execute(args, {} as never, f.factory.durable.ctx);
  try {
    const pinned = f.factory.catalog.model("anthropic/claude-haiku-5.5", "openrouter") as { compat?: { openRouterRouting?: unknown } } | undefined;
    assert.deepEqual(pinned?.compat?.openRouterRouting, { order: ["azure/eu"], allow_fallbacks: false });
    assert.equal(f.factory.catalog.model("gpt-6.2-sol", "openai-codex")?.provider, "openai-codex");
    assert.equal(f.factory.catalog.model("gemini-4-hydrogen", "antigravity")?.provider, "antigravity");

    // Reject openrouterProvider on non-OpenRouter rows and malformed tags.
    await assert.rejects(
      f.api.call("settingsPatch", {
        body: { models: { stack: [{ grade: "S", provider: "openai-codex", model: "gpt-6.2-sol", thinking: "high", openrouterProvider: "azure/eu" }] } },
      }),
      (e: TsfError) => e.status === 400 && /only applies to OpenRouter/.test(e.message),
    );
    await assert.rejects(
      f.api.call("settingsPatch", {
        body: { models: { stack: [{ grade: "S", model: "anthropic/claude-haiku-5.5", thinking: "high", openrouterProvider: "BAD TAG!" }] } },
      }),
      (e: TsfError) => e.status === 400 && /endpoint tag/.test(e.message),
    );

    // One-line formatting keeps openrouterProvider intact after a patch; switching provider via tsf_settings drops the pin cleanly.
    await f.api.call("settingsPatch", {
      body: {
        models: {
          stack: [
            { grade: "S", model: "anthropic/claude-haiku-5.5", thinking: "high", openrouterProvider: "azure/eu" },
            { grade: "A", provider: "openai-codex", model: "gpt-6.2-sol", thinking: "high" },
          ],
        },
      },
    });
    assert.match(readFileSync(join(dir, "settings.json"), "utf8"), /\{ "grade": "S", "model": "anthropic\/claude-haiku-5\.5", "thinking": "high", "openrouterProvider": "azure\/eu" \}/);
    const read = JSON.stringify((await run({ action: "read" })).output);
    assert.match(read, /endpoint azure\/eu/);
    const updated = await run({ action: "update", stack: [{ grade: "S", provider: "openai-codex", model: "gpt-6.2-astra" }] });
    assert.ok(!updated.isError);
    assert.equal(f.factory.settings.get().models.stack.find((r) => r.grade === "S")?.openrouterProvider, undefined);
  } finally {
    await f.close();
  }
});

test("Level 2 warnings cover enabled Tool Summary and subagents fail fast when their provider is disconnected", async () => {
  const dir = providerDir("tsf-l2-auth-");
  const previous = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  writeFileSync(
    join(dir, "openrouter-models.json"),
    JSON.stringify({
      fetchedAt: Date.now(),
      data: [{ id: "z-ai/glm-5.3-flash", name: "GLM Flash", context_length: 128_000, supported_parameters: ["reasoning"] }],
    }),
  );
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      agent: { model: "S", thinking: "xhigh" },
      subagents: { model: "A", thinking: "medium" },
      toolSummary: { model: "C", thinking: "low" },
      models: {
        stack: [
          { grade: "S", provider: "openai-codex", model: "gpt-6.2-astra", thinking: "xhigh" },
          { grade: "A", provider: "antigravity", model: "gemini-4-hydrogen", thinking: "xhigh" },
          { grade: "C+", provider: "openai-codex", model: "gpt-6-luna", thinking: "high" },
          { grade: "C", model: "z-ai/glm-5.3-flash", thinking: "high" },
        ],
      },
    }),
  );
  const f = await bootProvider(dir);
  try {
    // Active agent (Codex) and enabled Tool Summary (OpenRouter) both warn; disconnected subagents (Antigravity) do not spam startup warnings.
    let warnings = f.factory.state().warnings.join("\n");
    assert.match(warnings, /OpenAI Codex is not connected/);
    assert.match(warnings, /Tool Summary \(Lightweight C\) uses OpenRouter/);
    assert.doesNotMatch(warnings, /Antigravity is not connected/);

    // Disabling tool-summary or pointing it at the same provider as the agent removes the extra Tool Summary warning.
    await f.api.call("extensionSet", { params: { name: "tool-summary" }, body: { enabled: false } });
    warnings = f.factory.state().warnings.join("\n");
    assert.doesNotMatch(warnings, /Tool Summary/);
    await f.api.call("extensionSet", { params: { name: "tool-summary" }, body: { enabled: true } });
    await f.api.call("settingsPatch", { body: { toolSummary: { model: "C+" } } });
    warnings = f.factory.state().warnings.join("\n");
    assert.doesNotMatch(warnings, /Tool Summary/, "no duplicate warning when Tool Summary shares the active agent's provider");

    // Starting a subagent on a disconnected provider fails fast with a clear 400 error instead of creating a dead conversation.
    await assert.rejects(
      f.api.call("subagentRun", { body: { name: "Dig", prompt: "Inspect logs." } }),
      (e: TsfError) =>
        e.status === 400 && /Workhorse A uses Google Antigravity, which is not connected/.test(e.message) && /tsf auth login antigravity/.test(e.message),
    );
    assert.equal(f.factory.subagents.list().length, 0);
  } finally {
    await f.close();
    if (previous !== undefined) process.env.OPENROUTER_API_KEY = previous;
  }
});

test("Level 2 live mode: SubagentService fails fast on unavailable models and ToolSummary falls back or uses Codex cleanly", async (t) => {
  const dir = providerDir("tsf-l2-live-");
  const previous = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  await new FileCredentialStore(join(dir, "auth.json")).modify("antigravity", async () => ({
    type: "oauth",
    access: "ag-token",
    refresh: "ag-refresh",
    expires: Date.now() + 3600_000,
    projectId: "p-test",
    email: "factory@example.test",
  }));
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      agent: { model: "S", thinking: "xhigh" },
      subagents: { model: "A", thinking: "medium" },
      toolSummary: { model: "C+", thinking: "low" },
      models: {
        stack: [
          { grade: "S", provider: "openai-codex", model: "gpt-6.2-astra", thinking: "xhigh" },
          { grade: "A", provider: "antigravity", model: "gemini-4-hydrogen", thinking: "xhigh" },
          { grade: "C+", provider: "openai-codex", model: "gpt-6-luna", thinking: "high" },
        ],
      },
    }),
  );
  const prevOffline = process.env.PI_OFFLINE;
  process.env.PI_OFFLINE = "1";
  const f = await bootProvider(dir);
  const fetchImpl = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], opts?: RequestInit) => {
    if (String(url).startsWith(f.url + "/")) return fetchImpl(url, opts);
    if (String(url).endsWith(":fetchAvailableModels")) {
      return Response.json({ models: { "claude-sonnet-5-5-high": { displayName: "Sonnet", supportsThinking: true, maxTokens: 512_000 } } });
    }
    throw new Error("Unexpected request " + new URL(String(url)).pathname);
  });
  try {
    // Live discovery returns only claude-sonnet-5-5, so grade A (gemini-4-hydrogen) becomes unavailable -> SubagentService fails fast with 400.
    await f.api.call<AuthState>("authRefresh", { params: { provider: "antigravity" } });
    assert.equal(f.factory.auth.isConfigured("antigravity"), true);
    assert.equal(f.factory.catalog.info("gemini-4-hydrogen", "antigravity"), undefined);
    await assert.rejects(
      f.api.call("subagentRun", { body: { name: "Missing model", prompt: "Inspect." } }),
      (e: TsfError) => e.status === 400 && /Workhorse A is unavailable on Google Antigravity/.test(e.message),
    );
    assert.equal(f.factory.subagents.list().length, 0);

    // ToolSummary in live mode when Codex is disconnected skips completeSimple and records plainSummary cleanly.
    let completeCalls = 0;
    t.mock.method(f.factory.catalog.models, "completeSimple", async (model: { provider: string; id: string }) => {
      completeCalls++;
      return {
        role: "assistant",
        provider: model.provider,
        model: model.id,
        stopReason: "stop",
        content: [{ type: "text", text: "Checked workspace files via Codex." }],
        usage: { input: 10, output: 8, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0005 } },
      };
    });
    const convId = f.factory.agent().conversationId;
    const summarize = (f.factory.summaries as unknown as { summarize(c: number, calls: unknown[]): Promise<void> }).summarize.bind(f.factory.summaries);
    await summarize(convId, [{ callId: "c1", name: "read", args: '{"path":"README.md"}', result: "ok", isError: false }]);
    assert.equal(completeCalls, 0, "disconnected Tool Summary must skip completeSimple");
    let rows = f.factory.summaries.list(convId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].text, "Ran read.");
    assert.equal(rows[0].model, "none");

    // Once Codex is connected, ToolSummary calls completeSimple with the openai-codex model and prefixes the recorded model id.
    await new FileCredentialStore(join(dir, "auth.json")).modify("openai-codex", async () => ({
      type: "oauth",
      access: "codex-token",
      refresh: "codex-refresh",
      expires: Date.now() + 3600_000,
    }));
    await f.factory.auth.refresh();
    await summarize(convId, [{ callId: "c2", name: "bash", args: '{"command":"ls"}', result: "ok", isError: false }]);
    assert.equal(completeCalls, 1, "connected Codex Tool Summary calls completeSimple");
    rows = f.factory.summaries.list(convId);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].text, "Checked workspace files via Codex.");
    assert.equal(rows[1].model, "openai-codex:gpt-6-luna");
    assert.equal(rows[1].cost, 0.0005);
  } finally {
    await f.close();
    if (previous !== undefined) process.env.OPENROUTER_API_KEY = previous;
    if (prevOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = prevOffline;
  }
});
