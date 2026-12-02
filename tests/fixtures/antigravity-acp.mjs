#!/usr/bin/env node
// Synthetic ACP subprocess. Per-test copies can select a scenario in an adjacent .json file.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const settingsPath = process.argv[1] + ".json";
const fixture = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, "utf8")) : {};
if (process.argv.includes("--help")) {
	console.error(fixture.oldCli ? "Usage: agy" : process.argv.includes("acp") ? "Usage: agy acp [flags]\n--sandbox --agent --process-per-session --include-default-customizations --cli_dir_name --gemini-dir --app-data-dir" : "Available subcommands:\n  acp   Start the ACP server");
	process.exit(0);
}
if (process.argv[2] === "agents") {
	if (!fixture.missingProfile && existsSync(join(process.env.HOME, ".gemini/config/agents/learnharness/agent.md"))) console.log("learnharness");
	process.exit(0);
}
if (fixture.workerMarker) {
	// Like --process-per-session, launch a child in the ACP process group.
	// This worker ignores SIGTERM so cleanup must also reach lingering workers.
	spawn(process.execPath, ["--input-type=module", "-e", `
		import { createServer } from "node:net";
		import { writeFileSync } from "node:fs";
		process.on("SIGTERM", () => {});
		const server = createServer(socket => socket.end());
		server.listen(0, "127.0.0.1", () => writeFileSync(process.argv[1], JSON.stringify({ port: server.address().port, cwd: process.cwd(), pid: process.pid })));
	`, fixture.workerMarker], { stdio: "ignore" });
}

const models = [
	{ value: "gemini-fixture-pro", name: "Gemini fixture Pro" },
	{ value: "gemini-fixture-flash", name: "Gemini fixture Flash" },
	{ value: "gemini-fixture-fixed", name: "Gemini fixture Fixed" },
	{ value: "claude-fictional", name: "Other fixture" },
];
let model = models[0].value;
let effort = "high";
const sessionId = "fixture-session";
let servers = [];
let lastReportedWindow;
let promptIndex = 0;
function windowFor(modelId) {
	if (fixture.modelContextWindows && typeof fixture.modelContextWindows[modelId] === "number") return fixture.modelContextWindows[modelId];
	if (typeof fixture.contextWindowSize === "number") return fixture.contextWindowSize;
	return undefined;
}
function emitWindowIfChanged(modelId) {
	const size = windowFor(modelId);
	if (size !== undefined && size !== lastReportedWindow) {
		lastReportedWindow = size;
		update({ sessionUpdate: "usage_update", used: 0, size });
	}
}
function loadMcpConfigServers() {
	if (!process.argv.includes("--gemini-dir")) return [];
	const dir = process.argv[process.argv.indexOf("--gemini-dir") + 1];
	const file = join(dir, "config", "mcp_config.json");
	if (!existsSync(file)) return [];
	const parsed = JSON.parse(readFileSync(file, "utf8"));
	return Object.entries(parsed.mcpServers ?? {}).map(([name, entry]) => ({
		type: "http",
		name,
		url: entry.serverUrl ?? entry.url,
		headers: Object.entries(entry.headers ?? {}).map(([k, v]) => ({ name: k, value: v })),
	}));
}
const levels = () => model.endsWith("-pro") ? ["low", "high", "xhigh"] : model.endsWith("-flash") ? ["low", "medium", ...(fixture.flashOff ? ["off"] : [])] : [];
function config() {
	return [
		{ id: "model", name: "Model", category: "model", type: "select", options: models, currentValue: model },
		...(levels().length ? [{ id: "thought_level", name: "Thinking level", category: "thought_level", type: "select", options: levels().map(value => ({ value, name: value })), currentValue: effort }] : []),
	];
}
function write(message) {
	process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}
function log(file, row) {
	if (file) appendFileSync(file, JSON.stringify(row) + "\n");
}
function update(value) {
	write({ method: "session/update", params: { sessionId, update: value } });
}
let clientRequestId = 0;
function askClient(method, params) {
	const id = "client-" + ++clientRequestId;
	const answered = new Promise(resolve => clientRequests.set(id, resolve));
	write({ method, params, id });
	return answered;
}
// Sequence observed on agy acp 1.5.16. The native tool name is separate
// from its display title and model-supplied raw input.
async function permitted(call, index) {
	const toolCallId = "action-" + index;
	const name = "mcp_learnharness_" + call.name;
	const args = { ...call.args, toolSummary: "Grade the synthetic exercise" };
	const tool = { toolCallId, name, kind: "other", title: "Run " + name, rawInput: args, args };
	const options = [{ optionId: "once", kind: "allow_once", name: "Allow" }, { optionId: "no", kind: "reject_once", name: "Deny" }];
	const request = { sessionId, toolCall: { ...tool, sessionUpdate: "tool_call_update", status: "pending" }, options };
	if (fixture.probeBindings) {
		log(fixture.promptLog, { binding: "unpaired", answer: await askClient("session/request_permission", request) });
	}
	update({ ...tool, sessionUpdate: "tool_call", status: "in_progress" });
	update(request.toolCall);
	if (fixture.probeBindings) {
		log(fixture.promptLog, { binding: "wrong-session", answer: await askClient("session/request_permission", { ...request, sessionId: "another-session" }) });
		log(fixture.promptLog, { binding: "forged-args", answer: await askClient("session/request_permission", { ...request, toolCall: { ...request.toolCall, rawInput: { changed: true } } }) });
	}
	const answered = await askClient("session/request_permission", request);
	if (fixture.probeBindings) {
		log(fixture.promptLog, { binding: "paired", answer: answered });
		log(fixture.promptLog, { binding: "repeat", answer: await askClient("session/request_permission", request) });
	}
	return answered.result?.outcome?.outcome === "selected" && answered.result.outcome.optionId === "once";
}
// Minimal streamable HTTP MCP client. The real LearnHarness MCP server performs
// schema validation, admission, and holds tools/call until the Pi loop answers it.
async function callTools(server, calls) {
	let requestId = 0;
	const headers = { "content-type": "application/json", Accept: "application/json, text/event-stream", ...Object.fromEntries(server.headers.map(h => [h.name, h.value])) };
	const post = async (method, params, notification = false) => {
		const id = ++requestId;
		const response = await fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id }), method, params }) });
		if (!response.ok) throw Error("Rejected test MCP request");
		const sid = response.headers.get("mcp-session-id");
		if (sid) headers["mcp-session-id"] = sid;
		const body = await response.text();
		if (notification) return;
		const rows = response.headers.get("content-type")?.includes("text/event-stream") ? body.split("\n").filter(line => line.startsWith("data:")).map(line => JSON.parse(line.slice(5))) : [JSON.parse(body)];
		const rpc = rows.find(row => row.id === id);
		if (!rpc || rpc.error) throw Error("Test MCP protocol error");
		return rpc.result;
	};
	await post("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "Test Antigravity MCP client", version: "1.0" } });
	await post("notifications/initialized", {}, true);
	const offered = await post("tools/list", {});
	const available = calls.filter(call => offered.tools.some(tool => tool.name === call.name));
	const runCall = async (call, index) => {
		if (!call.bypassPermission && !await permitted(call, index)) {
			log(fixture.promptLog, { permissionDenied: call.name });
			return undefined;
		}
		const result = await post("tools/call", { name: call.name, arguments: call.args ?? {} });
		log(fixture.promptLog, { toolResult: result });
		return result;
	};
	const responses = [];
	if (fixture.toolCalls && !fixture.parallelToolCalls) {
		for (const [index, call] of available.entries()) responses.push(await runCall(call, index));
	} else responses.push(...await Promise.all(available.map(runCall)));
	return responses.filter(result => result !== undefined);
}
const lines = createInterface({ input: process.stdin });
const clientRequests = new Map();
async function handle({ method, id, params, result, error }) {
	if (method === undefined) {
		clientRequests.get(id)?.({ result, error });
		clientRequests.delete(id);
		return;
	}
	log(fixture.lifecycleLog, { method, pid: process.pid });
	switch (method) {
		case "initialize":
			if (fixture.environmentLog) {
				const geminiDir = process.argv.includes("--gemini-dir") ? process.argv[process.argv.indexOf("--gemini-dir") + 1] : undefined;
				const settingsFile = geminiDir && join(geminiDir, "antigravity-cli", "settings.json");
				const settings = settingsFile && existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, "utf8")) : {};
				const mcpConfigFile = geminiDir && join(geminiDir, "config", "mcp_config.json");
				const mcpConfig = mcpConfigFile && existsSync(mcpConfigFile) ? JSON.parse(readFileSync(mcpConfigFile, "utf8")) : undefined;
				log(fixture.environmentLog, {
					isolated: !!geminiDir && geminiDir !== join(process.env.HOME ?? "", ".gemini"),
					auth: settings.auth?.type, baseline: settings.toolPermission, rules: settings.permissions,
					mcpConfig,
					credentialsInherited: ["LH_DESKTOP_API_SECRET", "LH_TEST_OTHER_SECRET", "GOOGLE_API_KEY", "GEMINI_API_KEY", "AGY_ADC_AUTH", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT"].some(k => process.env[k]),
					clientInfo: params.clientInfo, capabilities: params.clientCapabilities,
				});
			}
			if (params.protocolVersion !== 1 || params.clientInfo.name !== "LearnHarness" || !params.clientInfo.version) throw Error("Wrong client");
			if (params.clientCapabilities.fs?.readTextFile || params.clientCapabilities.fs?.writeTextFile || params.clientCapabilities.terminal) throw Error("Unexpected capabilities");
			write({ id, result: {
				protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.16" },
				authMethods: [{ id: "oauth-personal" }, { id: "gemini-api-key" }],
				agentCapabilities: { promptCapabilities: { image: fixture.image !== false }, mcpCapabilities: { http: true }, _meta: { antigravity: { systemPrompt: { append: true } } } },
			} });
			break;
		case "session/new":
			if (fixture.authRequired && (!fixture.loginMarker || !existsSync(fixture.loginMarker))) {
				write({ id, error: { code: -32000, message: "Authentication required: synthetic-private-account-detail" } });
				break;
			}
			servers = params.mcpServers?.length ? params.mcpServers : loadMcpConfigServers();
			write({ id, result: { sessionId, configOptions: config() } });
			{
				const commands = ["plan", "grill-me", "learn"];
				if (fixture.fallbackProfile) commands.push("swarm", "teamwork");
				else if (!fixture.missingMarker) {
					const dir = process.argv[process.argv.indexOf("--gemini-dir") + 1];
					const file = join(dir, "config", "agents", "learnharness", "agent.md");
					const skills = JSON.parse(readFileSync(file, "utf8").match(/^skills: (.+)$/m)[1]);
					if (skills.length) commands.push(readFileSync(skills[0], "utf8").match(/^name: (.+)$/m)[1]);
				}
				update({ sessionUpdate: "available_commands_update", availableCommands: commands.map(name => ({ name, description: "Fixture CLI command" })) });
				emitWindowIfChanged(model);
			}
			break;
		case "authenticate":
			log(fixture.authLog, { methodId: params.methodId });
			if (params.methodId !== "oauth-personal") throw Error("Nonpersonal authentication");
			if (fixture.loginDelayMs) await delay(fixture.loginDelayMs);
			if (fixture.loginMarker) writeFileSync(fixture.loginMarker, "signed in");
			write({ id, result: {} });
			break;
		case "session/set_config_option":
			if (params.configId === "model" && models.some(row => row.value === params.value)) {
				model = params.value;
				effort = levels()[0];
			} else if (params.configId === "thought_level" && levels().includes(params.value)) {
				effort = params.value;
			} else {
				write({ id, error: { code: -32602, message: "Unavailable option" } });
				break;
			}
			write({ id, result: { configOptions: config() } });
			if (params.configId === "model") emitWindowIfChanged(model);
			break;
		case "session/prompt": {
			const currentPromptIndex = promptIndex++;
			const promptTexts = Array.isArray(params.prompt) ? params.prompt.filter(b => b?.type === "text").map(b => b.text).join("\n") : "";
			const isSeeding = promptTexts.includes("context only. Do NOT answer");
			log(fixture.promptLog, { model, effort, prompt: params.prompt, mcpServers: servers.map(s => s.name), isSeeding, promptIndex: currentPromptIndex });
			if (fixture.stallPrompt || fixture.stallPromptIndex === currentPromptIndex) break;
			if (fixture.promptError) { write({ id, error: fixture.promptError }); break; }
			if (isSeeding) {
				if (fixture.seedingUsageUpdate) update({ sessionUpdate: "usage_update", ...fixture.seedingUsageUpdate });
				if (fixture.seedingThought) update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: fixture.seedingThought } });
				if (fixture.seedingToolCall && servers.length) {
					await callTools(servers[0], [fixture.seedingToolCall]);
				}
				update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: fixture.seedingReply ?? "OK" } });
				write({ id, result: { stopReason: fixture.seedingStopReason ?? "end_turn" } });
				break;
			}
			if (fixture.usageUpdate) update({ sessionUpdate: "usage_update", ...fixture.usageUpdate });
			if (fixture.thought) update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: fixture.thought } });
			for (const [i, p] of (fixture.permissionTests ?? []).entries()) {
				const requestId = "permission-" + i;
				const answered = new Promise(resolve => clientRequests.set(requestId, resolve));
				write({ method: p.method ?? "session/request_permission", id: requestId, params: { sessionId, ...p.params } });
				const answer = await answered;
				log(fixture.promptLog, { permissionAnswer: answer });
			}
			if (fixture.stdoutToolOnly) update({ sessionUpdate: "tool_call", toolCallId: "fixture-unadmitted", title: "learnharness / read", status: "in_progress", rawInput: { key: "synthetic" } });
			for (const chunk of fixture.beforeToolUpdates ?? []) update(chunk);
			let text = fixture.reply ?? "Fixture Gemini response";
			const call = fixture.toolCallsByModel?.[model] ?? fixture.toolCall;
			const calls = fixture.parallelToolCalls ?? fixture.toolCalls ?? (call ? [call] : []);
			if (calls.length && servers.length) {
				const results = await callTools(servers[0], calls);
				if (fixture.stallAfterToolResult && results.length) break;
				if (fixture.afterToolUsageUpdate) update({ sessionUpdate: "usage_update", ...fixture.afterToolUsageUpdate });
				const output = results.map(result => result.content.find(block => block.type === "text")?.text ?? "").join(" ");
				if (output) text = fixture.reply ?? output;
			}
			update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
			write({ id, result: { stopReason: fixture.stopReason ?? "end_turn", ...(fixture.usage && { usage: fixture.usage }) } });
			break;
		}
		default:
			if (id !== undefined) write({ id, error: { code: -32601, message: "Unsupported method" } });
	}
}
lines.on("line", line => {
	const request = JSON.parse(line);
	void handle(request).catch(() => { if (request.id !== undefined) write({ id: request.id, error: { code: -32603, message: "Fixture failed" } }); });
});
