import type { Api, Model, ModelThinkingLevel, ThinkingLevelMap } from "@earendil-works/pi-ai";
import packageMetadata from "../../../package.json" with { type: "json" };
import { ANTIGRAVITY_API, ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";
import { AntigravityError, interrupted } from "./errors.ts";
import { AcpProcess, record, SETUP_TIMEOUT_MS } from "./process.ts";
import { AcpPermissions } from "./permissions.ts";

export type AcpContent = { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };
export interface AcpMcpServer {
	type: "http";
	name: string;
	url: string;
	headers: { name: string; value: string }[];
}
export interface AntigravitySession {
	sessionId: string;
	image: boolean;
	readonly contextWindow: number | undefined;
	readonly reasoning: ModelThinkingLevel | undefined;
	supportsReasoning(level: ModelThinkingLevel): boolean;
	setReasoning(level: ModelThinkingLevel, timeoutMs?: number): Promise<void>;
	assertReady(): void;
	prompt(content: AcpContent[], options?: { allowTools?: boolean }): Promise<{ stopReason: string; usage?: unknown }>;
	cancel(): void;
	close(): Promise<void>;
}

type Row = Record<string, unknown>;
type Select = { id: string; currentValue: string; choices: Row[] };
const allLevels: readonly ModelThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const USAGE_UPDATE_SETTLE_MS = 50;
const USAGE_AFTER_COMMANDS_MS = 10;

export function positiveSafeInt(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function asThinkingLevel(value: unknown): ModelThinkingLevel | undefined {
	return typeof value === "string" && (allLevels as readonly string[]).includes(value) ? value as ModelThinkingLevel : undefined;
}
function select(configOptions: unknown, category: string): Select | undefined {
	if (!Array.isArray(configOptions)) return undefined;
	const option = configOptions.map(record).find(row => row.category === category);
	if (!option) return undefined;
	if (option.type !== "select" || typeof option.id !== "string" || typeof option.currentValue !== "string" || !Array.isArray(option.options)) throw new AntigravityError("incompatible");
	// ACP SelectOptions may be grouped.
	const choices = option.options.flatMap(row => Array.isArray(record(row).options) ? record(row).options as unknown[] : [row]).map(record);
	return { id: option.id, currentValue: option.currentValue, choices };
}

async function initialize(client: AcpProcess, timeoutMs: number): Promise<Row> {
	const result = await client.request("initialize", {
		protocolVersion: 1,
		clientInfo: { name: "LearnHarness", version: packageMetadata.version },
		clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
	}, timeoutMs);
	if (result.protocolVersion !== 1 || record(result.agentInfo).name !== "Antigravity ACP Server") throw new AntigravityError("acp_unsupported");
	if (!Array.isArray(result.authMethods) || !result.authMethods.some(method => record(method).id === "oauth-personal")) throw new AntigravityError("incompatible");
	return record(result.agentCapabilities);
}

function onAbort(client: AcpProcess, signal?: AbortSignal): () => void {
	const abort = () => client.abort(signal && interrupted(signal));
	signal?.addEventListener("abort", abort, { once: true });
	if (signal?.aborted) abort();
	return () => signal?.removeEventListener("abort", abort);
}

// 1.5.16 quietly opens the default agent if the supplied name was not loaded.
// The custom agent excludes all default components. The three CLI commands
// below still exist in that configuration; default skills such as swarm do not.
function restrictedCommands(value: unknown, marker: string): boolean {
	if (!Array.isArray(value)) return false;
	const names = value.map(row => record(row).name);
	const allowed = ["plan", "grill-me", "learn", marker];
	return names.includes(marker) && new Set(names).size === names.length && names.every(name => typeof name === "string" && allowed.includes(name));
}

async function waitForCommands(ready: Promise<void>, signal: AbortSignal, timeoutMs: number) {
	if (signal.aborted) throw signal.reason;
	let timer: NodeJS.Timeout | undefined;
	let abort = () => {};
	try {
		await Promise.race([ready, new Promise<never>((_, reject) => {
			abort = () => reject(signal.reason);
			signal.addEventListener("abort", abort, { once: true });
			timer = setTimeout(() => reject(new AntigravityError("incompatible")), timeoutMs);
		})]);
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", abort);
	}
	if (signal.aborted) throw signal.reason;
}

async function newSession(client: AcpProcess, mcpServers: AcpMcpServer[], timeoutMs: number, systemPrompt?: string, onUpdate?: (update: Row) => void, toolNames: readonly string[] = []) {
	const announcements = new Map<string, boolean>();
	const earlyUsage = new Map<string, Row>();
	let sessionId: string | undefined;
	let acknowledge!: () => void;
	const ready = new Promise<void>(resolve => { acknowledge = resolve; });
	const verify = (restricted: boolean) => {
		if (!restricted) client.rejectProfile();
		acknowledge();
	};
	const permissions = new AcpPermissions(toolNames);
	client.onRequest = (method, params) => permissions.answer(method, params);
	client.onNotification = (method, params) => {
		if (method !== "session/update" || typeof params.sessionId !== "string" || (sessionId && sessionId !== params.sessionId)) return;
		const update = record(params.update);
		if (update.sessionUpdate === "available_commands_update") {
			const restricted = restrictedCommands(update.availableCommands, client.marker);
			if (sessionId) {
				verify(restricted);
				onUpdate?.(update);
			} else announcements.set(params.sessionId, restricted);
		} else if (sessionId) {
			permissions.observe(sessionId, update);
			onUpdate?.(update);
		} else if (update.sessionUpdate === "usage_update") {
			earlyUsage.set(params.sessionId, update);
		}
	};
	const result = await client.request("session/new", {
		cwd: client.cwd, mcpServers,
		...(systemPrompt && { _meta: { antigravity: { systemPrompt: { append: systemPrompt } } } }),
	}, timeoutMs);
	if (!result.sessionId || typeof result.sessionId !== "string") throw new AntigravityError("incompatible");
	sessionId = result.sessionId;
	if (earlyUsage.has(sessionId)) onUpdate?.(earlyUsage.get(sessionId)!);
	earlyUsage.clear();
	if (announcements.has(sessionId)) verify(announcements.get(sessionId)!);
	announcements.clear();
	await waitForCommands(ready, client.signal, timeoutMs);
	return { id: sessionId, config: result.configOptions, permissions };
}

async function setChoice(client: AcpProcess, sessionId: string, config: unknown, category: string, value: string, timeoutMs: number) {
	const option = select(config, category);
	if (!option?.choices.some(choice => choice.value === value)) throw new AntigravityError("incompatible");
	const result = await client.request("session/set_config_option", { sessionId, configId: option.id, value }, timeoutMs);
	if (select(result.configOptions, category)?.currentValue !== value) throw new AntigravityError("incompatible");
	return result.configOptions;
}

function levels(config: unknown): { reasoning: boolean; thinkingLevelMap: ThinkingLevelMap } {
	const option = select(config, "thought_level");
	const thinkingLevelMap: ThinkingLevelMap = {};
	for (const level of allLevels) {
		thinkingLevelMap[level] = option?.choices.some(row => row.value === level) ? level : null;
	}
	const reasoning = allLevels.some(level => level !== "off" && thinkingLevelMap[level] !== null);
	if (option && !allLevels.some(level => thinkingLevelMap[level] !== null)) throw new AntigravityError("incompatible");
	return { reasoning, thinkingLevelMap };
}

export async function discoverAntigravity(signal?: AbortSignal): Promise<Model<Api>[]> {
	const timeout = AbortSignal.timeout(SETUP_TIMEOUT_MS);
	const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
	const client = await AcpProcess.open(bounded);
	const detach = onAbort(client, bounded);
	try {
		let currentContextWindow = 0;
		let stepToken = 0;
		let updatedAtStep = -1;
		let commandsAtStep = -1;
		let activeWait: { step: number; finish(): void; tighten(): void } | undefined;
		const onUpdate = (update: Row) => {
			if (update.sessionUpdate === "usage_update") {
				const size = positiveSafeInt(update.size);
				if (size === undefined) return;
				currentContextWindow = size;
				updatedAtStep = stepToken;
				if (activeWait?.step === stepToken) activeWait.finish();
				return;
			}
			if (update.sessionUpdate === "available_commands_update") {
				commandsAtStep = stepToken;
				if (activeWait?.step === stepToken) activeWait.tighten();
			}
		};
		const settleWindow = async (step: number) => {
			if (bounded.aborted) throw interrupted(bounded);
			if (updatedAtStep === step) return;
			let timer: NodeJS.Timeout | undefined;
			let abort = () => {};
			await new Promise<void>(resolve => {
				const finish = () => {
					if (activeWait?.step === step) activeWait = undefined;
					clearTimeout(timer);
					bounded.removeEventListener("abort", abort);
					resolve();
				};
				const tighten = () => {
					clearTimeout(timer);
					timer = setTimeout(finish, USAGE_AFTER_COMMANDS_MS);
				};
				activeWait = { step, finish, tighten };
				abort = finish;
				bounded.addEventListener("abort", abort, { once: true });
				timer = setTimeout(finish, commandsAtStep === step ? USAGE_AFTER_COMMANDS_MS : USAGE_UPDATE_SETTLE_MS);
			});
			if (bounded.aborted) throw interrupted(bounded);
		};
		const capabilities = await initialize(client, SETUP_TIMEOUT_MS);
		const initialStep = ++stepToken;
		const session = await newSession(client, [], SETUP_TIMEOUT_MS, undefined, onUpdate);
		await settleWindow(initialStep);
		const selections = select(session.config, "model");
		const models: Model<Api>[] = [];
		const image = record(capabilities.promptCapabilities).image === true;
		for (const { value: id, name } of selections?.choices ?? []) {
			if (typeof id !== "string" || !id.startsWith("gemini-") || typeof name !== "string") continue;
			const step = ++stepToken;
			const config = await setChoice(client, session.id, session.config, "model", id, SETUP_TIMEOUT_MS);
			await settleWindow(step);
			models.push({
				id, name, api: ANTIGRAVITY_API, provider: ANTIGRAVITY_PROVIDER, baseUrl: "",
				input: image ? ["text", "image"] : ["text"], ...levels(config),
				// ACP provides no model pricing or max output tokens; contextWindow comes from live usage_update when reported.
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: currentContextWindow, maxTokens: 0,
			});
		}
		if (!models.length) throw new AntigravityError("incompatible");
		return models;
	} finally {
		detach();
		await client.close();
	}
}

export async function authenticateAntigravity(signal?: AbortSignal): Promise<void> {
	const client = await AcpProcess.open(signal);
	const detach = onAbort(client, signal);
	try {
		await initialize(client, SETUP_TIMEOUT_MS);
		await client.request("authenticate", { methodId: "oauth-personal" }, 5 * 60_000);
	} finally {
		detach();
		await client.close();
	}
}

export interface AntigravitySessionInput {
	model: Model<Api>;
	reasoning?: ModelThinkingLevel;
	systemPrompt: string;
	mcpServers: AcpMcpServer[];
	toolNames: string[];
	signal?: AbortSignal;
	timeoutMs?: number;
	onUpdate(update: Row): void;
}

function validateTools(input: AntigravitySessionInput): void {
	if (input.toolNames.length === 0 && input.mcpServers.length === 0) return;
	const server = input.mcpServers[0];
	if (input.mcpServers.length !== 1 || server?.type !== "http" || server.name !== "learnharness" ||
		!/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(server.url) || server.headers.length !== 1 ||
		server.headers[0]?.name.toLowerCase() !== "authorization" || !/^Bearer [a-f0-9]{64}$/.test(server.headers[0].value)) {
		throw new AntigravityError("incompatible");
	}
}

export async function openAntigravitySession(input: AntigravitySessionInput): Promise<AntigravitySession> {
	validateTools(input);
	if (input.model.provider !== ANTIGRAVITY_PROVIDER || !input.model.id.startsWith("gemini-")) throw new AntigravityError("incompatible");
	const timeoutMs = input.timeoutMs ? Math.min(SETUP_TIMEOUT_MS, input.timeoutMs) : SETUP_TIMEOUT_MS;
	const client = await AcpProcess.open(input.signal, timeoutMs, input.toolNames, input.mcpServers);
	const detach = onAbort(client, input.signal);
	try {
		const capabilities = await initialize(client, timeoutMs);
		if (input.mcpServers.length && record(capabilities.mcpCapabilities).http !== true) throw new AntigravityError("incompatible");
		if (input.systemPrompt && record(record(record(capabilities._meta).antigravity).systemPrompt).append !== true) throw new AntigravityError("incompatible");
		let contextWindow: number | undefined;
		const onUpdate = (update: Row) => {
			if (update.sessionUpdate === "usage_update") {
				const size = positiveSafeInt(update.size);
				if (size !== undefined) contextWindow = size;
			}
			input.onUpdate(update);
		};
		// Pass mcpServers: [] to session/new because learnharness is configured via the
		// isolated profile's mcp_config.json (which supports timeoutSeconds and eager tools).
		const session = await newSession(client, [], timeoutMs, input.systemPrompt, onUpdate, input.toolNames);
		let currentConfig = await setChoice(client, session.id, session.config, "model", input.model.id, timeoutMs);
		if (input.reasoning) {
			currentConfig = await setChoice(client, session.id, currentConfig, "thought_level", input.reasoning, timeoutMs);
			if (select(currentConfig, "model")?.currentValue !== input.model.id) throw new AntigravityError("incompatible");
		}
		const image = record(capabilities.promptCapabilities).image === true;
		return {
			sessionId: session.id,
			image,
			get contextWindow() { return contextWindow; },
			get reasoning() { return asThinkingLevel(select(currentConfig, "thought_level")?.currentValue); },
			supportsReasoning: level => select(currentConfig, "thought_level")?.choices.some(choice => choice.value === level) === true,
			setReasoning: async (level, stepTimeoutMs = timeoutMs) => {
				if (select(currentConfig, "thought_level")?.currentValue === level) return;
				const effective = await setChoice(client, session.id, currentConfig, "thought_level", level, stepTimeoutMs);
				if (select(effective, "model")?.currentValue !== input.model.id) throw new AntigravityError("incompatible");
				currentConfig = effective;
			},
			assertReady: () => client.signal.throwIfAborted(),
			prompt: async (content, options) => {
				if (!image && content.some(block => block.type === "image")) throw new AntigravityError("incompatible");
				session.permissions.start(session.id, options?.allowTools !== false);
				const result = await client.request("session/prompt", { sessionId: session.id, prompt: content }, 0);
				if (typeof result.stopReason !== "string") throw new AntigravityError("incompatible");
				return { stopReason: result.stopReason, usage: result.usage };
			},
			cancel: () => {
				client.notify("session/cancel", { sessionId: session.id });
				client.abort();
			},
			close: () => client.close(),
		};
	} catch (error) {
		await client.close();
		throw error;
	} finally { detach(); }
}
