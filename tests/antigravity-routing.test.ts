import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-antigravity-routing-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
process.env.LH_IGNORE_ENV_KEYS = "1";
process.env.LH_ANTIGRAVITY_BIN = path.join(scratch, "missing-agy");

const { modelCatalog, catalogContextLimits, refreshConnectionCatalog } = await import("../src/server/model-catalog.ts");
const { stores } = await import("../src/server/stores.ts");
const { providerKeyPresent } = await import("../src/server/keys.ts");
const { connectionBackgroundAllowed } = await import("../src/agent/subscription-connections.ts");

after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test("an unconnected Antigravity route is visible but cannot fund foreground or background requests", () => {
	const catalog = modelCatalog();
	assert.deepEqual(catalog.providers.find((provider) => provider.id === "antigravity"),
		{ id: "antigravity", envVar: "", keyPresent: false });
	assert.equal(providerKeyPresent("antigravity"), false);
	assert.equal(connectionBackgroundAllowed("antigravity"), false);
	assert.equal(catalog.models.some((model) => model.provider === "antigravity"), false);
});

test("a saved Gemini lesson with a disconnected CLI reports the sign-in step before changing the lesson", async () => {
	const { handleChatRequest } = await import("../src/server/chat-handler.ts");
	const chat = stores.chatStore.createChat("Offline Gemini lesson", undefined, { model: { provider: "antigravity", id: "gemini-fixture" } });
	const response = await handleChatRequest(new Request("http://localhost/api/chat", {
		method: "POST", body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "Count by twos." } }),
	}));
	assert.equal(response.status, 503);
	assert.match((await response.json()).error, /Antigravity.*Providers/);
	assert.deepEqual(stores.chatStore.getChat(chat.id)?.messages, []);
});

const pro = { provider: "antigravity", id: "gemini-fixture-pro" };
const flash = { provider: "antigravity", id: "gemini-fixture-flash" };
const agy = path.join(scratch, "agy");
const promptLog = path.join(scratch, "prompts.jsonl");

async function connectFixture(allowBackgroundUse = false) {
	fs.copyFileSync(new URL("./fixtures/antigravity-acp.mjs", import.meta.url), agy);
	fs.chmodSync(agy, 0o700);
	fs.writeFileSync(agy + ".json", JSON.stringify({ promptLog }));
	fs.writeFileSync(promptLog, "");
	process.env.LH_ANTIGRAVITY_BIN = agy;
	stores.settingsStore.writeSettings({ version: 1, antigravity: { enabled: true, allowBackgroundUse },
		models: { strong: { model: pro, thinkingLevel: "high" }, cheap: { model: flash, thinkingLevel: "medium" }, vision: { model: pro, thinkingLevel: "low" } } });
	await refreshConnectionCatalog("antigravity", { force: true });
}

test("a saved CLI connection discovers account models and validates the lesson's persisted provider and effort", async () => {
	await connectFixture();
	const catalog = modelCatalog();
	const entry = catalog.models.find((model) => model.provider === pro.provider && model.id === pro.id);
	assert.ok(entry, "Gemini model from the ACP session is selectable");
	assert.deepEqual(entry.supportedLevels, ["low", "high", "xhigh"]);
	assert.equal(entry.cost, null);
	assert.equal(entry.contextWindow, null);
	assert.equal(entry.maxTokens, null);
	assert.equal(connectionBackgroundAllowed("antigravity"), false);
	const chat = stores.chatStore.createChat("Gemini model selection");
	const { PUT } = await import("../app/api/chats/[id]/settings/route.ts");
	const request = new Request("http://localhost/api/chats/" + chat.id + "/settings", {
		method: "PUT", body: JSON.stringify({ model: flash, thinkingLevel: "medium" }),
	});
	assert.equal((await PUT(request, { params: Promise.resolve({ id: chat.id }) })).status, 200);
	assert.deepEqual(stores.chatStore.getChat(chat.id)?.settings, { model: flash, thinkingLevel: "medium" });
});

test("a plugin can use the selected Gemini interactively, and a background call spends no quota until consent", async () => {
	await connectFixture();
	const { createPluginInference } = await import("../src/server/plugin-inference.ts");
	const adapter = createPluginInference({ signal: new AbortController().signal, dataDirectory: path.join(scratch, "plugin") });
	const request = { model: { ...flash, thinkingLevel: "medium" as const },
		context: { messages: [{ role: "user" as const, timestamp: 1, content: "Count to two." }] } };
	const denied = await adapter.inference.complete({ ...request, purpose: "background" });
	assert.equal(denied.stopReason, "error");
	assert.match(denied.errorMessage ?? "", /background.*Providers/i);
	assert.equal(fs.readFileSync(promptLog, "utf8"), "");
	const answer = await adapter.inference.complete({ ...request, purpose: "user" });
	assert.equal(answer.stopReason, "stop", answer.errorMessage);
	assert.deepEqual([answer.provider, answer.model], ["antigravity", "gemini-fixture-flash"]);
	const sent = JSON.parse(fs.readFileSync(promptLog, "utf8"));
	assert.equal(sent.model, flash.id);
	assert.equal(sent.effort, "medium");
	await connectFixture(true);
	const automatic = await adapter.inference.complete({ ...request, purpose: "background" });
	assert.equal(automatic.stopReason, "stop", automatic.errorMessage);
	assert.match(fs.readFileSync(promptLog, "utf8"), /Count to two/);
});

test("a side-question speed can follow the lesson provider independently of the global Gemini slot", async () => {
	const { PUT } = await import("../app/api/settings/[section]/route.ts");
	const { resolveSideQuestionSpec } = await import("../src/core/settings-resolution.ts");
	stores.settingsStore.writeSettings({ version: 1, models: { strong: { model: pro } } });
	const section = { params: Promise.resolve({ section: "agent" }) };
	const body = (override: object) => new Request("http://localhost/api/settings/agent", {
		method: "PUT", body: JSON.stringify({ models: { sideQuestion: override } }),
	});
	const saved = await PUT(body({ speed: "fast" }), section);
	assert.equal(saved.status, 200, await saved.text());
	const settings = stores.settingsStore.readSettings();
	assert.equal(resolveSideQuestionSpec({ model: { provider: "chatgpt", id: "gpt-6.2-astra" } }, settings)?.speed, "fast");
	assert.equal(resolveSideQuestionSpec({ model: flash }, settings)?.speed, undefined);
	assert.equal((await PUT(body({ model: flash, speed: "fast" }), section)).status, 400);
});

function scenario(options: object) {
	fs.writeFileSync(agy + ".json", JSON.stringify({ promptLog, ...options }));
}

function prompts() {
	const rows = fs.readFileSync(promptLog, "utf8").trim().split("\n").filter(Boolean);
	return rows.map((row) => JSON.parse(row) as { model?: string; effort?: string; prompt?: unknown; toolResult?: unknown });
}

async function lessonText(chatId: string, text: string) {
	const { handleChatRequest } = await import("../src/server/chat-handler.ts");
	const { runningTurn } = await import("../src/server/turn-runs.ts");
	const ack = await handleChatRequest(new Request("http://localhost/api/chat", {
		method: "POST", body: JSON.stringify({ chatId, input: { type: "text", text } }),
	}));
	assert.equal(ack.status, 200, await ack.text());
	const run = runningTurn(chatId);
	return run ? new Response(run.subscribe()).text() : "";
}

test("a saved Off preference overrides the ACP model's reasoning default", async () => {
	await connectFixture();
	scenario({ flashOff: true });
	await refreshConnectionCatalog("antigravity", { force: true });
	const chat = stores.chatStore.createChat("Gemini reasoning disabled", undefined, { model: flash, thinkingLevel: "off" });
	await lessonText(chat.id, "Count the sides of a triangle.");
	assert.equal(prompts().find(row => row.model === flash.id)?.effort, "off");
});

test("a running lesson switches from Google API to Antigravity and replays the saved exchange", async t => {
	await connectFixture();
	const { saveKey, deleteKey } = await import("../src/server/keys.ts");
	const key = "fixture-google-key-for-lesson-switch";
	assert.equal(saveKey("GEMINI_API_KEY", key).ok, true);
	t.after(() => { deleteKey("GEMINI_API_KEY"); });
	const studio = { provider: "google", id: "gemini-2.5-flash" };
	const fetch = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		assert.equal(new URL(request.url).origin, "https://generativelanguage.googleapis.com");
		assert.equal(request.headers.get("x-goog-api-key"), key);
		const response = { candidates: [{ index: 0, content: { role: "model", parts: [{ text: "Ten ones make one ten." }] }, finishReason: "STOP" }] };
		return new Response(`data: ${JSON.stringify(response)}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
	});
	const chat = stores.chatStore.createChat("Place-value switch", undefined, { model: studio });
	assert.match(await lessonText(chat.id, "How many ones make a ten?"), /Ten ones make one ten/);
	assert.equal(prompts().length, 0);
	const { PUT } = await import("../app/api/chats/[id]/settings/route.ts");
	const saved = await PUT(new Request(`http://localhost/api/chats/${chat.id}/settings`, {
		method: "PUT", body: JSON.stringify({ model: flash, thinkingLevel: "medium" }),
	}), { params: Promise.resolve({ id: chat.id }) });
	assert.equal(saved.status, 200, await saved.text());
	scenario({ reply: "Two tens make twenty." });
	assert.match(await lessonText(chat.id, "Now explain two tens."), /Two tens make twenty/);
	assert.equal(fetch.mock.callCount(), 1);
	const [call] = prompts();
	assert.equal(call?.model, flash.id);
	assert.equal(call.effort, "medium");
	assert.match(JSON.stringify(call.prompt), /How many ones make a ten\?.*Ten ones make one ten\..*Now explain two tens\./);
});

test("the probe executes a lesson tool, the teacher continues its history and a side question can choose a different Gemini", async () => {
	await connectFixture();
	const chat = stores.chatStore.createChat("Place value", undefined, { model: pro, thinkingLevel: "xhigh" });
	scenario({
		toolCalls: [
			{ name: "list_sessions", args: {} },
			{ name: "probe_done", args: { assessment: {
				strands: [{ strand: "Place value", assessment: "The learner can count to ten." }],
			} } },
		],
	});
	const stream = await lessonText(chat.id, "I can count to ten.");
	const assessment = stores.chatStore.getChat(chat.id)?.messages.find((message) => message.role === "toolResult" && message.toolName === "probe_done");
	assert.ok(assessment?.role === "toolResult" && !assessment.isError, stream);
	assert.ok(prompts().some((row) => row.toolResult), "the local tool result reached the ACP agent");
	scenario({ reply: "Ten ones make one ten." });
	const second = await lessonText(chat.id, "Explain tens now.");
	assert.match(second, /Ten ones make one ten/);
	const replay = prompts().findLast((row) => row.model === pro.id)!;
	assert.equal(replay.effort, "xhigh");
	assert.match(JSON.stringify(replay.prompt), /I can count to ten/);
	assert.match(JSON.stringify(replay.prompt), /Explain tens now/);
	const saved = stores.chatStore.getChat(chat.id)!;
	const anchor = saved.messages.findLast((message) => message.role === "assistant");
	assert.ok(anchor);
	const prefs = stores.settingsStore.readSettings()!;
	stores.settingsStore.writeSettings({ ...prefs, agent: { models: { sideQuestion: { model: flash, thinkingLevel: "medium" } } } });
	const { sideChats } = await import("../src/server/side-chat.ts");
	const reply = await sideChats.ask(chat.id, { anchor: { messageId: anchor.id, partId: anchor.id + "-t0", blockIndex: 0, blockText: "" },
		text: "Show a second example.", quotes: [] });
	assert.equal(reply.status, 200);
	assert.match(await reply.text(), /Ten ones make one ten/);
	const side = prompts().findLast((row) => row.model === flash.id)!;
	assert.equal(side.effort, "medium");
	assert.match(JSON.stringify(side.prompt), /Show a second example/);
	stores.chatStore.deleteChat(chat.id);
});

test("the practice agent uses the strong Gemini slot for a new session", async () => {
	await connectFixture();
	const { createChat } = await import("../src/server/chats.ts");
	const chat = createChat("Multiplication practice", "practice");
	await lessonText(chat.id, "Practice multiplying two by three.");
	assert.equal(stores.chatStore.getChat(chat.id)?.turns?.at(-1)?.model, "antigravity:gemini-fixture-pro");
	const call = prompts().find((row) => row.model);
	assert.equal(call?.model, pro.id);
	assert.equal(call?.effort, "high");
	assert.match(JSON.stringify(call.prompt), /multiplying two by three/);
});

test("notes extraction and audit send each submit tool to its configured Gemini role and persist the findings", async () => {
	await connectFixture(true);
	const record = stores.settingsStore.readSettings()!;
	stores.settingsStore.writeSettings({ ...record, agent: { models: { auditor: { model: pro, thinkingLevel: "xhigh" } } } });
	scenario({ toolCallsByModel: {
		[flash.id]: { name: "submit_findings", args: { propositions: [{ id: "p1", name: "Tens", statement: "Ten ones make one ten.", aliases: [] }], chains: [] } },
		[pro.id]: { name: "submit_review", args: { links: [] } },
	} });
	const { extraction } = await import("../src/server/chat-handler.ts");
	const stats = await extraction.importNotes({ filePath: "synthetic-tens.txt", text: "Ten ones make one ten." });
	assert.deepEqual(stats, { nodes: 1, chains: 0 });
	assert.deepEqual(prompts().filter((r) => r.model).map((r) => [r.model, r.effort]), [[flash.id, "medium"], [pro.id, "xhigh"]]);
});

async function untilReady(check: () => boolean) {
	const expires = Date.now() + 45_000;
	while (!check()) {
		if (Date.now() >= expires) assert.fail("Timed out waiting for the local fixture");
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

test("plugin error and cancellation reach the caller, and revoking consent stops an active background Gemini request", async () => {
	await connectFixture(true);
	const { createPluginInference } = await import("../src/server/plugin-inference.ts");
	const { POST } = await import("../app/api/antigravity/route.ts");
	const adapter = createPluginInference({ signal: new AbortController().signal, dataDirectory: path.join(scratch, "plugin-errors") });
	const request = { model: flash, context: { messages: [{ role: "user" as const, timestamp: 1, content: "Count to four." }] } };

	scenario({ promptError: { code: 429, message: "quota: private fixture detail" } });
	const quota = await adapter.inference.complete({ ...request, purpose: "user" });
	assert.equal(quota.stopReason, "error");
	assert.match(quota.errorMessage ?? "", /quota|usage limit/i);
	assert.doesNotMatch(quota.errorMessage ?? "", /private fixture detail/);

	scenario({ stallPrompt: true });
	const controller = new AbortController();
	const foreground = adapter.inference.complete({ ...request, purpose: "user", signal: controller.signal });
	await untilReady(() => prompts().length === 2);
	controller.abort();
	assert.equal((await foreground).stopReason, "aborted");

	const background = adapter.inference.complete({ ...request, purpose: "background" });
	await untilReady(() => prompts().length === 3);
	const revoke = await POST(new Request("http://localhost/api/antigravity", {
		method: "POST", headers: { Origin: "http://localhost", "Content-Type": "application/json", "x-learnharness-antigravity": "1" },
		body: JSON.stringify({ op: "consent", enabled: false }),
	}));
	assert.equal(revoke.status, 200);
	assert.equal((await background).stopReason, "aborted");
	const denied = await adapter.inference.complete({ ...request, purpose: "background" });
	assert.equal(denied.stopReason, "error");
	assert.equal(prompts().length, 3);
});

test("a recovered research job uses its current role override and records the Gemini result", async () => {
	await connectFixture(true);
	const record = stores.settingsStore.readSettings()!;
	stores.settingsStore.writeSettings({ ...record, agent: { models: {
		researcher: { model: pro, thinkingLevel: "low" },
		pdfReader: { model: { provider: "antigravity", id: "gemini-no-longer-listed" } },
	} } });
	// A disconnected lesson holds the worker result for later delivery, so
	// the only chargeable operation in this scenario is the worker itself.
	const chat = stores.chatStore.createChat("Awaiting research", undefined, { model: { provider: "chatgpt", id: "unavailable" } });
	const job = stores.jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "fixture-research", input: { question: "What makes ten ones?" } });
	const missing = stores.jobStore.createJob({ kind: "pdf", chatId: chat.id, toolCallId: "fixture-pdf", input: { path: "unused.pdf", question: "Read page one" } });
	const { recoverStaleJobs } = await import("../src/server/jobs.ts");
	await import("../src/server/chat-handler.ts"); // installs the production job runner
	recoverStaleJobs();
	await untilReady(() => stores.jobStore.getJob(missing.id)?.status !== "running");
	assert.match(stores.jobStore.getJob(missing.id)?.error ?? "", /model|catalog/i);
	await untilReady(() => stores.jobStore.getJob(job.id)?.status !== "running");
	const done = stores.jobStore.getJob(job.id)!;
	assert.equal(done.status, "done", done.error);
	assert.deepEqual(done.result, { brief: "Fixture Gemini response", sources: [] });
	assert.equal(done.usage?.model, "antigravity:gemini-fixture-pro");
	assert.equal(prompts()[0]?.effort, "low");
});

test("automatic lesson compaction checks consent and uses the lesson's own Gemini model", async () => {
	await connectFixture();
	const { piEngineForSpec } = await import("../src/agent/models.ts");
	const { kickCompaction, awaitCompaction } = await import("../src/server/compaction.ts");
	const { newUserMessage, activeCompactionOf } = await import("../src/core/index.ts");
	const chat = stores.chatStore.createChat("Synthetic lesson summary");
	const examples = ["hundreds", "tens", "ones"].map((unit) => newUserMessage((unit + " ").repeat(12_000)));
	stores.chatStore.saveMessages(chat.id, [...examples, newUserMessage("Continue with tens.")]);
	const deps = () => ({
		engine: piEngineForSpec({ ...pro, thinkingLevel: "low" }, true),
		modelId: "antigravity:gemini-fixture-pro", kind: "teach" as const, chatStore: stores.chatStore,
		systemPromptTokens: 100, thresholdTokens: 500, canStart: () => connectionBackgroundAllowed(pro.provider),
	});
	kickCompaction(deps, chat.id);
	await awaitCompaction(chat.id);
	assert.equal(prompts().length, 0);
	await connectFixture(true);
	kickCompaction(deps, chat.id);
	await awaitCompaction(chat.id);
	const summary = activeCompactionOf(stores.chatStore.getChat(chat.id)!.messages);
	assert.ok(summary);
	assert.match(summary.content, /\[SESSION HISTORY COMPACTED\][\s\S]*Fixture Gemini response$/);
	assert.equal(summary.details.model, "antigravity:gemini-fixture-pro");
	assert.equal(prompts()[0]?.effort, "low");
});

test("plugin agents and workers use the saved CLI model and execute the worker's submit tool", async (t) => {
	await connectFixture(true);
	const { createPluginInference } = await import("../src/server/plugin-inference.ts");
	const { createPluginAgentService } = await import("../src/agent/plugin-agents.ts");
	const { createPluginWorkerService } = await import("../src/agent/plugin-workers.ts");
	const { createPluginAgentRecordStore } = await import("../src/store/plugin-agent-records.ts");
	const { createPluginTaskRecordStore } = await import("../src/store/plugin-task-records.ts");
	const { Type } = await import("typebox");
	const adapter = createPluginInference({ signal: new AbortController().signal, dataDirectory: path.join(scratch, "plugin-roles") });
	const agents = createPluginAgentService({ store: createPluginAgentRecordStore(path.join(scratch, "agents")), engineFor: adapter.engineFor });
	const workers = createPluginWorkerService({ store: createPluginTaskRecordStore(path.join(scratch, "tasks")), engineFor: adapter.engineFor });
	t.after(async () => { await Promise.all([agents.dispose(), workers.dispose()]); });
	scenario({ toolCall: { name: "grade_tens", args: {} } });
	agents.register({ id: "tens", model: pro, instructions: "Give a place-value example.", tools: [{
		name: "grade_tens", description: "Grade the example.", parameters: Type.Object({}),
		execute: async () => {
			scenario({ reply: "A replayed request" });
			return { content: [{ type: "text", text: "The plugin graded ten." }], details: {} };
		},
	}] });
	const agent = agents.create("tens");
	await agents.send(agent.id, "Count by tens", { requestId: "fixture-agent", purpose: "user" });
	await untilReady(() => agents.get(agent.id).status !== "running");
	assert.equal(agents.get(agent.id).status, "idle");
	assert.ok(prompts().some(row => JSON.stringify(row.toolResult)?.includes("The plugin graded ten.")),
		"the waiting ACP agent received the managed plugin's real tool result");
	scenario({ toolCalls: [{ name: "read_unit", args: {} }, { name: "submit_result", args: { result: "ten" } }] });
	workers.register({ id: "count", instructions: "Read then submit the unit.", resultSchema: Type.String(),
		tools: () => [{ name: "read_unit", label: "Read unit", description: "Read the given unit.", parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: "The stored unit is ten." }], details: {} }) }] });
	const task = workers.start("count", { model: flash, purpose: "background", input: {}, prompt: "Name the unit.", requestId: "fixture-worker" });
	const result = await workers.wait(task.id);
	assert.deepEqual(result, { id: task.id, status: "succeeded", result: "ten" });
	assert.ok(prompts().some(row => JSON.stringify(row.toolResult)?.includes("The stored unit is ten.")));
	assert.deepEqual(prompts().filter((r) => r.model).map((r) => r.model), [pro.id, flash.id]);
});

test("the demo builder, visual maker and PDF reader use Gemini tools and image input through their assigned slots", async () => {
	await connectFixture(true);
	const { piEngineForSpec } = await import("../src/agent/models.ts");
	const { resolveRoleSpec } = await import("../src/core/settings-resolution.ts");
	const { runDemoBuilder } = await import("../src/agent/subagents/demo-builder.ts");
	const { runVisualMaker } = await import("../src/agent/subagents/visual-maker.ts");
	const { runPdfReaderAgent } = await import("../src/agent/subagents/pdf-reader.ts");
	const { headlessOverride } = await import("../src/agent/subagents/headless.ts");
	const record = stores.settingsStore.readSettings()!;
	const engine = (role: "demoBuilder" | "visualMaker" | "pdfReader") => piEngineForSpec(resolveRoleSpec(role, record)!, true);
	const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64");
	const headless: NonNullable<typeof headlessOverride.current> = {
		available: () => true, unavailableReason: () => null,
		runDemo: async () => ({ ok: true, consoleErrors: [], pageErrors: [], failedRequests: [] }),
		renderSvg: async () => {
			scenario({ reply: "The rendered square is visible." });
			return png;
		},
		renderPdfPages: async (_file, pages) => {
			scenario({ reply: "Pages consulted: 1" });
			return pages.map((page) => ({ page, png }));
		},
	};
	const html = "<!doctype html><p>Ten ones make one ten.</p>";
	scenario({ toolCall: { name: "write_demo", args: { html } } });
	const demo = await runDemoBuilder({ title: "Tens", brief: "Display ten ones." }, { engine: engine("demoBuilder"), headless, maxSteps: 3 });
	assert.equal(demo.html, html, demo.notes);
	assert.equal(demo.tested, true);
	assert.equal(prompts().find((row) => row.model)?.model, flash.id);

	const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>';
	scenario({ toolCall: { name: "write_svg", args: { svg } } });
	const visual = await runVisualMaker({ brief: "Draw one square." }, { engine: engine("visualMaker"), headless, maxIterations: 5 });
	assert.equal(visual.svg, svg, visual.notes);
	assert.ok(prompts().some((row) => row.model === pro.id && JSON.stringify(row.prompt).includes("image/png")), "the visual agent saw its rendered image");

	scenario({ toolCall: { name: "pdf_render", args: { pages: "1" } }, reply: "Pages consulted: 1" });
	const pdf = await runPdfReaderAgent({ path: path.join(import.meta.dirname, "fixtures", "sample-3page.pdf"), question: "Read page one." },
		{ engine: engine("pdfReader"), headless, maxIterations: 4 });
	assert.deepEqual(pdf.pagesRead, [1], pdf.brief);
	assert.match(pdf.brief, /Pages consulted: 1/);
	assert.ok(prompts().some((row) => row.model === pro.id && /rendered page\(s\)/.test(JSON.stringify(row.prompt)) && JSON.stringify(row.prompt).includes("image/png")));
});

test("discovered Antigravity context windows populate modelCatalog and catalogContextLimits", async () => {
	await connectFixture(true);
	scenario({ contextWindowSize: 1_048_576 });
	await refreshConnectionCatalog("antigravity", { force: true });
	const catalog = modelCatalog();
	const proEntry = catalog.models.find((model) => model.provider === pro.provider && model.id === pro.id);
	assert.equal(proEntry?.contextWindow, 1_048_576);
	assert.equal(catalogContextLimits().get("antigravity:gemini-fixture-pro"), 1_048_576);
	assert.equal(catalogContextLimits().get("antigravity:gemini-fixture-flash"), 1_048_576);
});

test("compaction, side-chat, and background plugin inference succeed on Antigravity when inputs exceed 145 KiB", async () => {
	await connectFixture(true);
	scenario({ contextWindowSize: 1_048_576, reply: "Oversized Gemini summary and reply." });
	await refreshConnectionCatalog("antigravity", { force: true });

	// 1. Oversized compaction (> 191 KiB serialized span)
	const { piEngineForSpec } = await import("../src/agent/models.ts");
	const { kickCompaction, awaitCompaction } = await import("../src/server/compaction.ts");
	const { newUserMessage, activeCompactionOf, newMessageId } = await import("../src/core/index.ts");
	const compactChat = stores.chatStore.createChat("Oversized compaction");
	const hugeSpan = Array.from({ length: 6 }, (_, i) => newUserMessage(`SECTION_${i} ` + "alpha ".repeat(11_000)));
	stores.chatStore.saveMessages(compactChat.id, [...hugeSpan, newUserMessage("TAIL_COMPACTION_MARKER")]);
	kickCompaction(() => ({
		engine: piEngineForSpec({ ...pro, thinkingLevel: "xhigh" }, true),
		modelId: "antigravity:gemini-fixture-pro", kind: "teach", chatStore: stores.chatStore,
		systemPromptTokens: 100, thresholdTokens: 500, canStart: () => connectionBackgroundAllowed(pro.provider),
	}), compactChat.id);
	await awaitCompaction(compactChat.id);
	const marker = activeCompactionOf(stores.chatStore.getChat(compactChat.id)!.messages);
	assert.ok(marker, "oversized compaction summary must land");
	assert.match(marker.content, /Oversized Gemini summary and reply\./);
	const compactionPrompts = prompts();
	assert.ok(compactionPrompts.length >= 2, `expected multi-chunk compaction, got ${compactionPrompts.length}`);

	// 2. Oversized side-chat (> 191 KiB lesson document)
	fs.writeFileSync(promptLog, "");
	const sideChatRecord = stores.chatStore.createChat("Oversized side chat", undefined, { model: pro, thinkingLevel: "high" });
	const anchorId = newMessageId();
	stores.chatStore.saveMessages(sideChatRecord.id, [
		newUserMessage("Teach me distributed systems."),
		{
			id: anchorId, role: "assistant", api: "antigravity-acp", provider: "antigravity", model: pro.id,
			stopReason: "stop", timestamp: Date.now(),
			usage: { input: 60_000, output: 1_000, cacheRead: 0, cacheWrite: 0, totalTokens: 61_000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			content: [{ type: "text", text: "LECTURE_START " + "consensus ".repeat(22_000) + " LECTURE_END" }],
		},
	]);
	const { sideChats } = await import("../src/server/side-chat.ts");
	const sideRes = await sideChats.ask(sideChatRecord.id, {
		anchor: { messageId: anchorId, partId: `${anchorId}-t0`, blockIndex: 0, blockText: "" },
		text: "Clarify consensus quorums.",
		quotes: [],
	});
	assert.equal(sideRes.status, 200);
	assert.match(await sideRes.text(), /Oversized Gemini summary and reply\./);
	assert.ok(prompts().length >= 2, "oversized side-chat should use multi-chunk seeding");

	// 3. Oversized background worker / plugin inference (> 191 KiB input)
	fs.writeFileSync(promptLog, "");
	const { createPluginInference } = await import("../src/server/plugin-inference.ts");
	const adapter = createPluginInference({ signal: new AbortController().signal, dataDirectory: path.join(scratch, "plugin-large") });
	const workerReply = await adapter.inference.complete({
		model: { ...pro, thinkingLevel: "high" },
		purpose: "background",
		context: { messages: [{ role: "user", timestamp: 1, content: "WORKER_START " + "payload ".repeat(30_000) + " WORKER_END" }] },
	});
	assert.equal(workerReply.stopReason, "stop", workerReply.errorMessage);
	assert.ok(prompts().length >= 2, "oversized background inference should use multi-chunk seeding");
	assert.match(JSON.stringify(prompts().at(-1)?.prompt), /WORKER_END/);

	// 4. Oversized tool-using background subagent (> 191 KiB brief -> multi-chunk seed + tool call on final chunk)
	fs.writeFileSync(promptLog, "");
	const { runDemoBuilder } = await import("../src/agent/subagents/demo-builder.ts");
	const demoHtml = "<!doctype html><p>Oversized brief demo.</p>";
	scenario({ contextWindowSize: 1_048_576, toolCall: { name: "write_demo", args: { html: demoHtml } } });
	const demo = await runDemoBuilder(
		{ title: "Large brief", brief: "DEMO_START " + "spec ".repeat(40_000) + " DEMO_END" },
		{
			engine: piEngineForSpec({ ...pro, thinkingLevel: "high" }, true),
			headless: {
				available: () => true, unavailableReason: () => null,
				runDemo: async () => ({ ok: true, consoleErrors: [], pageErrors: [], failedRequests: [] }),
				renderSvg: async () => Buffer.alloc(0),
				renderPdfPages: async () => [],
			},
			maxSteps: 3,
		},
	);
	assert.equal(demo.html, demoHtml, demo.notes);
	assert.equal(demo.tested, true);
	const demoPrompts = prompts().filter((row) => row.prompt);
	assert.ok(demoPrompts.length >= 2, "oversized demo subagent should seed across multiple chunks");
	assert.match(JSON.stringify(demoPrompts.at(-1)?.prompt), /DEMO_END/);
});

test("extraction reports a clear Antigravity stage-unavailable message and warms a cold Antigravity catalog in prepareStages", async () => {
	const { ExtractionStageUnavailableError, formatExtractionError } = await import("../src/agent/subagents/extraction.ts");
	const err = new ExtractionStageUnavailableError("extractor", "antigravity");
	const formatted = formatExtractionError(err);
	assert.match(formatted, /Antigravity.*Providers/);
	assert.match(formatted, /No API-key fallback was used\./);

	// Simulate a cold process with Antigravity enabled on disk before the first catalog discovery.
	await connectFixture(true);
	const connectionKey = Symbol.for("lh.antigravity.connection");
	const conn = (globalThis as Record<symbol, { state: string; models: unknown[]; checkedAt: number }>)[connectionKey]!;
	conn.state = "checking";
	conn.models = [];
	conn.checkedAt = 0;
	scenario({ toolCallsByModel: {
		[flash.id]: { name: "submit_findings", args: { propositions: [{ id: "p-warm", name: "Warmup", statement: "Cold Antigravity catalog warms up before extraction.", aliases: [] }], chains: [] } },
		[pro.id]: { name: "submit_review", args: { links: [] } },
	} });
	const record = stores.settingsStore.readSettings()!;
	stores.settingsStore.writeSettings({ ...record, agent: { models: { auditor: { model: pro, thinkingLevel: "xhigh" } } } });
	const { extraction } = await import("../src/server/chat-handler.ts");
	const stats = await extraction.importNotes({ filePath: "cold-antigravity-warmup.txt", text: "Cold Antigravity catalog warms up before extraction." });
	assert.deepEqual(stats, { nodes: 1, chains: 0 });
});

test("listJobs waits for in-flight initialAntigravityDiscovery before restoring an Antigravity probe handoff", async () => {
	await connectFixture(true);
	const { listJobs, setTurnRunner, discardChatDeliveries } = await import("../src/server/jobs.ts");
	const chat = stores.chatStore.createChat("Probe handoff after restart", undefined, { model: pro });
	stores.chatStore.saveMessages(chat.id, [
		{
			id: "m_probe_assistant", role: "assistant", api: "antigravity-acp", provider: "antigravity", model: pro.id,
			stopReason: "toolUse", timestamp: 1,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			content: [{ type: "toolCall", id: "call_probe_done", name: "probe_done", arguments: { assessment: { strands: [] } } }],
		},
		{
			id: "r_probe_done", role: "toolResult", toolCallId: "call_probe_done", toolName: "probe_done",
			content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 2,
		},
	]);

	const wakes: string[] = [];
	setTurnRunner(async (id) => { wakes.push(id); return 200; });

	const connectionKey = Symbol.for("lh.antigravity.connection");
	const conn = (globalThis as Record<symbol, { checkedAt: number; refresh?: { controller: AbortController; task: Promise<void> } }>)[connectionKey]!;
	const savedCheckedAt = conn.checkedAt;
	const savedRefresh = conn.refresh;
	let finishDiscovery!: () => void;
	const discovery = new Promise<void>((resolve) => { finishDiscovery = resolve; });
	conn.checkedAt = 0;
	conn.refresh = { controller: new AbortController(), task: discovery };
	try {
		listJobs(chat.id);
		await new Promise((resolve) => setTimeout(resolve, 20));
		const wakeState = (globalThis as unknown as { __lhWakePipeline?: { queues?: Map<string, unknown[]> } }).__lhWakePipeline;
		assert.equal(wakeState?.queues?.get(chat.id)?.length ?? 0, 0, "handoff must not queue before initial Antigravity discovery finishes");
		assert.equal(wakes.length, 0);

		conn.checkedAt = Date.now();
		conn.refresh = undefined;
		finishDiscovery();
		await discovery;
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.ok((wakeState?.queues?.get(chat.id)?.length ?? 0) > 0 || wakes.length > 0, "handoff restores once initial discovery settles");
	} finally {
		conn.checkedAt = savedCheckedAt;
		conn.refresh = savedRefresh;
		discardChatDeliveries(chat.id);
	}
});
