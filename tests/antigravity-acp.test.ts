import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { AntigravityError, antigravityErrorCode, authenticateAntigravity, discoverAntigravity } from "../src/agent/antigravity/index.ts";
import { openAntigravitySession } from "../src/agent/antigravity/session.ts";
import { createToolBridge, type ToolBridge } from "../src/agent/claude-code/tool-bridge.ts";

const fixturePath = fileURLToPath(new URL("./fixtures/antigravity-acp.mjs", import.meta.url));

function useFixture(t: TestContext, fixture: object = {}) {
	const dir = mkdtempSync(join(tmpdir(), "lh-acp-test-"));
	const binary = join(dir, "agy.mjs");
	const previous = process.env.LH_ANTIGRAVITY_BIN;
	copyFileSync(fixturePath, binary);
	chmodSync(binary, 0o700);
	writeFileSync(binary + ".json", JSON.stringify(fixture));
	process.env.LH_ANTIGRAVITY_BIN = binary;
	t.after(() => {
		if (previous === undefined) delete process.env.LH_ANTIGRAVITY_BIN;
		else process.env.LH_ANTIGRAVITY_BIN = previous;
		rmSync(dir, { recursive: true, force: true });
	});
	return { binary, dir };
}

test("discovery selects each Gemini in the account and reads its own reasoning levels and ACP image support", async t => {
	useFixture(t);
	const models = await discoverAntigravity();
	assert.deepEqual(models.map(model => [model.id, model.provider, model.api, getSupportedThinkingLevels(model), model.input]), [
		["gemini-fixture-pro", "antigravity", "antigravity-acp", ["low", "high", "xhigh"], ["text", "image"]],
		["gemini-fixture-flash", "antigravity", "antigravity-acp", ["low", "medium"], ["text", "image"]],
		["gemini-fixture-fixed", "antigravity", "antigravity-acp", ["off"], ["text", "image"]],
	]);
});

test("the CLI uses an isolated personal profile and receives neither API credentials nor application secrets", async t => {
	const { binary, dir } = useFixture(t);
	const environmentLog = join(dir, "observed.jsonl");
	writeFileSync(binary + ".json", JSON.stringify({ environmentLog }));
	for (const key of ["LH_TEST_OTHER_SECRET", "GOOGLE_API_KEY", "GEMINI_API_KEY", "AGY_ADC_AUTH", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT"]) {
		const prior = process.env[key];
		process.env[key] = "fictional-credential";
		t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
	}
	await discoverAntigravity();
	const info = JSON.parse(readFileSync(environmentLog, "utf8"));
	assert.equal(info.isolated, true);
	assert.equal(info.auth, "oauth-personal");
	assert.equal(info.baseline, "strict");
	assert.equal(info.credentialsInherited, false);
	assert.deepEqual(info.rules.allow, []);
	for (const action of ["command", "read_file", "write_file", "read_url", "execute_url", "mcp"]) assert.ok(info.rules.deny.includes(action + "(*)"));
});

test("a CLI that silently falls back to its default agent cannot accept a learning prompt", async t => {
	const { binary, dir } = useFixture(t);
	const [model] = await discoverAntigravity();
	const lifecycleLog = join(dir, "actions.jsonl");
	writeFileSync(binary + ".json", JSON.stringify({ fallbackProfile: true, lifecycleLog }));
	await assert.rejects(async () => {
		const session = await openAntigravitySession({ model: model!, mcpServers: [], toolNames: [], systemPrompt: "", onUpdate() {} });
		try { await session.prompt([{ type: "text", text: "synthetic lesson" }]); }
		finally { await session.close(); }
	}, (error: unknown) => error instanceof AntigravityError && error.code === "incompatible");
	assert.doesNotMatch(readFileSync(lifecycleLog, "utf8"), /session\/prompt/);
});

test("a configuration that exposes only the three built-in commands still needs evidence of the exact session's profile", async t => {
	useFixture(t, { missingMarker: true });
	await assert.rejects(discoverAntigravity(), (error: unknown) => error instanceof AntigravityError && error.code === "incompatible");
});

test("a missing personal login is redacted and only explicit oauth-personal authentication opens it", async t => {
	const { binary, dir } = useFixture(t);
	const authLog = join(dir, "login.jsonl");
	writeFileSync(binary + ".json", JSON.stringify({ authRequired: true, loginMarker: join(dir, "ok"), authLog, image: false }));
	await assert.rejects(discoverAntigravity(), (error: unknown) => error instanceof AntigravityError && error.code === "auth_required" && !error.message.includes("synthetic-private"));
	await authenticateAntigravity();
	assert.deepEqual(JSON.parse(readFileSync(authLog, "utf8")), { methodId: "oauth-personal" });
	const models = await discoverAntigravity();
	assert.ok(models.every(model => model.input.length === 1 && model.input[0] === "text"));
});

test("unavailable installations, missing ACP and missing declared profiles have distinct typed errors", async t => {
	const { binary, dir } = useFixture(t);
	for (const [path, fixture, code] of [
		[join(dir, "missing"), {}, "cli_missing"], [binary, { oldCli: true }, "acp_unsupported"], [binary, { missingProfile: true }, "incompatible"],
	] as const) {
		process.env.LH_ANTIGRAVITY_BIN = path;
		writeFileSync(binary + ".json", JSON.stringify(fixture));
		await assert.rejects(discoverAntigravity(), (err: unknown) => err instanceof AntigravityError && err.code === code);
	}
});

test("display names, tool IDs and raw input in permission requests cannot authorize tools, terminal or file access", async t => {
	const { binary, dir } = useFixture(t);
	const promptLog = join(dir, "permissions.jsonl");
	const toolCall = { title: "mcp__learnharness__read", toolCallId: "learnharness/read", kind: "read", rawInput: { server: "learnharness", tool: "read" } };
	const options = [{ optionId: "yes", kind: "allow_once", name: "Allow" }];
	writeFileSync(binary + ".json", JSON.stringify({ promptLog, permissionTests: [
		{ params: { toolCall, options } }, { params: { sessionId: "unrelated-session", toolCall, options } },
		{ method: "fs/read_text_file", params: { path: "synthetic.txt" } },
		{ method: "terminal/create", params: { command: "echo", args: ["test"] } },
	] }));
	const [model] = await discoverAntigravity();
	const session = await openAntigravitySession({ model: model!, reasoning: "xhigh", mcpServers: [], toolNames: [], systemPrompt: "", onUpdate() {} });
	try { await session.prompt([{ type: "text", text: "permission check" }]); }
	finally { await session.close(); }
	const rows = readFileSync(promptLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
	assert.equal(rows[0].effort, "xhigh");
	assert.deepEqual(rows.slice(1, 3).map(row => row.permissionAnswer.result.outcome.outcome), ["cancelled", "cancelled"]);
	assert.deepEqual(rows.slice(3).map(row => row.permissionAnswer.error.code), [-32601, -32601]);
});

test("an observed native MCP tool call authorizes only its own matching permission request, once", async t => {
	const { binary, dir } = useFixture(t);
	const promptLog = join(dir, "bindings.jsonl");
	writeFileSync(binary + ".json", JSON.stringify({ promptLog, probeBindings: true, toolCall: { name: "grade", args: { answer: 7 } } }));
	const [model] = await discoverAntigravity();
	const called: string[] = [];
	let bridge: ToolBridge;
	bridge = await createToolBridge([{ name: "grade", description: "Grade an answer", parameters: { type: "object", properties: { answer: { type: "integer" } } } }], {
		onCall() {
			const [call] = bridge.getPendingToolCalls();
			assert.ok(call);
			called.push(call.name);
			bridge.resolveToolCall(call, { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: "correct" }], isError: false, timestamp: 1 });
		},
		onError(error) { t.diagnostic(error.message); },
	}, "bridge");
	t.after(() => bridge.close());
	const session = await openAntigravitySession({ model: model!, mcpServers: [bridge.acpServer], toolNames: ["grade"], systemPrompt: "",
		onUpdate(update) {
			// A presentation consumer can annotate its copy. Binding must retain
			// the originally observed native arguments.
			if (update.sessionUpdate === "tool_call") (update.rawInput as Record<string, unknown>).answer = 0;
		},
	});
	try { await session.prompt([{ type: "text", text: "Grade seven." }]); }
	finally { await session.close(); }
	const rows = readFileSync(promptLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
	assert.deepEqual(rows.filter(row => row.binding).map(row => [row.binding, row.answer.result?.outcome]), [
		["unpaired", { outcome: "cancelled" }], ["wrong-session", { outcome: "cancelled" }], ["forged-args", { outcome: "cancelled" }],
		["paired", { outcome: "selected", optionId: "once" }], ["repeat", { outcome: "cancelled" }],
	]);
	assert.deepEqual(called, ["grade"]);
});

test("cancelling personal login reaps its worker, removes the per-session profile and leaves no login marker", { skip: process.platform === "win32" }, async t => {
	const { binary, dir } = useFixture(t);
	const workerMarker = join(dir, "worker.json");
	const loginMarker = join(dir, "login");
	const authLog = join(dir, "auth.jsonl");
	writeFileSync(binary + ".json", JSON.stringify({ workerMarker, loginMarker, authLog, loginDelayMs: 60_000 }));
	const controller = new AbortController();
	t.after(() => controller.abort());
	const login = authenticateAntigravity(controller.signal);
	const result = assert.rejects(login, (err: unknown) => err instanceof AntigravityError && err.code === "aborted");
	const until = Date.now() + 25_000;
	while ((!existsSync(workerMarker) || !existsSync(authLog)) && Date.now() < until) await delay(20);
	assert.ok(existsSync(workerMarker) && existsSync(authLog));
	const { port, cwd, pid } = JSON.parse(readFileSync(workerMarker, "utf8"));
	controller.abort();
	await result;
	assert.equal(existsSync(loginMarker), false);
	assert.equal(existsSync(dirname(cwd)), false);
	const listening = await new Promise<boolean>(resolve => {
		const socket = connect(port, "127.0.0.1");
		socket.once("connect", () => { socket.destroy(); resolve(true); });
		socket.once("error", () => resolve(false));
	});
	if (listening) process.kill(pid, "SIGKILL");
	assert.equal(listening, false);
});

test("provider quota errors retain the usage-limit classification and redact RPC diagnostics", async t => {
	useFixture(t, { promptError: { code: -32603, message: "RESOURCE_EXHAUSTED (429) for synthetic-private-account-detail" } });
	const [model] = await discoverAntigravity();
	const session = await openAntigravitySession({ model: model!, mcpServers: [], toolNames: [], systemPrompt: "", onUpdate() {} });
	try {
		await assert.rejects(session.prompt([{ type: "text", text: "Test quota." }]), (err: unknown) => err instanceof AntigravityError && err.code === "quota" && !err.message.includes("synthetic-private"));
	} finally { await session.close(); }
});

test("a second module bundle can classify legitimate CLI errors while ordinary objects cannot impersonate a lost login", async () => {
	const path = new URL("../src/agent/antigravity/errors.ts?other-copy", import.meta.url);
	const other: { AntigravityError: typeof AntigravityError } = await import(path.href);
	const error = new other.AntigravityError("auth_required");
	assert.ok(!(error instanceof AntigravityError));
	assert.equal(antigravityErrorCode(error), "auth_required");
	assert.equal(antigravityErrorCode({ code: "auth_required" }), undefined);
});

test("discovery captures per-model context windows from ACP usage_update notifications", async t => {
	useFixture(t, {
		modelContextWindows: {
			"gemini-fixture-pro": 1_048_576,
			"gemini-fixture-flash": 1_048_576,
			"gemini-fixture-fixed": 262_144,
		},
	});
	const models = await discoverAntigravity();
	assert.deepEqual(models.map(model => [model.id, model.contextWindow]), [
		["gemini-fixture-pro", 1_048_576],
		["gemini-fixture-flash", 1_048_576],
		["gemini-fixture-fixed", 262_144],
	]);
});

test("session setup writes isolated eager MCP config with >30m timeoutSeconds", async t => {
	const { binary, dir } = useFixture(t);
	const environmentLog = join(dir, "mcp-env.jsonl");
	writeFileSync(binary + ".json", JSON.stringify({ environmentLog }));
	const [model] = await discoverAntigravity();
	const bridge = await createToolBridge([{ name: "grade", description: "Grade", parameters: { type: "object", properties: {} } }], undefined, "bridge");
	t.after(() => bridge.close());
	const session = await openAntigravitySession({ model: model!, mcpServers: [bridge.acpServer], toolNames: ["grade"], systemPrompt: "", onUpdate() {} });
	try {
		await session.prompt([{ type: "text", text: "Check config." }]);
	} finally {
		await session.close();
	}
	const rows = readFileSync(environmentLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
	const mcpServer = rows.at(-1)?.mcpConfig?.mcpServers?.learnharness;
	assert.ok(mcpServer, "expected mcp_config.json learnharness server");
	assert.equal(mcpServer.serverUrl, bridge.acpServer.url);
	assert.ok(mcpServer.timeoutSeconds >= 1860, `expected timeoutSeconds >= 1860, got ${mcpServer.timeoutSeconds}`);
	assert.deepEqual(mcpServer.enabledTools, ["grade"]);
	assert.deepEqual(mcpServer.tools?.grade, { eager: true, background: "off" });
});
