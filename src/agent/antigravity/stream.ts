import { isDeepStrictEqual } from "node:util";
import {
	createAssistantMessageEventStream, type Api, type AssistantMessage, type AssistantMessageEventStream,
	type Message, type Model, type ModelThinkingLevel, type SimpleStreamOptions, type TextContent, type ThinkingContent,
	type Tool, type ToolCall, type ToolResultMessage, type TranscriptContext,
} from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools, toToolDeclaration } from "@earendil-works/pi-ai/utils/transcript";
import type { LhMessage } from "../../core/native-messages.ts";
import { createToolBridge, type PendingToolCall, type ToolBridge } from "../claude-code/tool-bridge.ts";
import { offerWorkerContinuation } from "../worker-request-admission.ts";
import { AntigravityError, antigravityErrorCode, interrupted, markAntigravityError } from "./errors.ts";
import { record, SETUP_TIMEOUT_MS } from "./process.ts";
import { openAntigravitySession, positiveSafeInt, type AcpContent, type AntigravitySession } from "./session.ts";
import { acpHistory, acpPromptChunks } from "./transcript.ts";

const TURN_TIMEOUT_MS = 5 * 60_000;
const SEED_TURN_TIMEOUT_MS = 2 * 60_000;
export const ANTIGRAVITY_IDLE_TIMEOUT_MS = 30 * 60_000;

function isHigherThanLow(level: ModelThinkingLevel | undefined): boolean {
	return level === "medium" || level === "high" || level === "xhigh" || level === "max";
}

function assertSeedCompleted(stopReason: string): void {
	switch (stopReason) {
		case "end_turn":
		case "max_tokens":
		case "max_turn_requests":
			return;
		case "cancelled":
			throw new AntigravityError("aborted");
		case "refusal":
			throw new AntigravityError("unavailable");
		default:
			throw new AntigravityError("incompatible");
	}
}

type StreamOwner = { workerSignal?: AbortSignal; consentSignal?: AbortSignal; release?: () => void };
type StreamOptions = Omit<SimpleStreamOptions, "reasoning"> & { reasoning?: ModelThinkingLevel };

class PiTurn {
	readonly stream = createAssistantMessageEventStream();
	readonly message: AssistantMessage & Pick<LhMessage, "cliContextWindow">;
	deliveredToolResult = false;
	private block?: TextContent | ThinkingContent;

	constructor(
		readonly model: Model<Api>, readonly options: StreamOptions, readonly beforeDispatch?: () => void,
		readonly owner?: StreamOwner,
	) {
		this.message = {
			role: "assistant", api: model.api, provider: model.provider, model: model.id,
			content: [], stopReason: "pending", timestamp: Date.now(),
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		};
	}

	get timeoutMs() {
		const ms = this.options.timeoutMs;
		return ms !== undefined && Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : TURN_TIMEOUT_MS;
	}

	start() {
		this.stream.push({ type: "start", partial: this.message });
	}

	setContextWindow(tokens: number | undefined) {
		if (this.message.stopReason === "pending" && tokens !== undefined) this.message.cliContextWindow = tokens;
	}

	updateUsage(update: Record<string, unknown>) {
		if (this.message.stopReason !== "pending") return;
		const size = positiveSafeInt(update.size);
		if (size !== undefined) this.setContextWindow(size);
		const used = positiveSafeInt(update.used);
		if (used !== undefined) {
			const counts = this.message.usage;
			counts.input = used;
			counts.output = 0;
			counts.cacheRead = 0;
			counts.cacheWrite = 0;
			counts.totalTokens = used;
		}
	}

	update(update: Record<string, unknown>) {
		const content = record(update.content);
		if (update.sessionUpdate !== "agent_message_chunk" && update.sessionUpdate !== "agent_thought_chunk") return;
		if (content.type !== "text" || typeof content.text !== "string" || !content.text) return;
		const type = update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking";
		if (this.block?.type !== type) {
			this.endBlock();
			this.block = type === "text" ? { type, text: "" } : { type, thinking: "" };
			const contentIndex = this.message.content.push(this.block) - 1;
			this.stream.push({ type: `${type}_start`, contentIndex, partial: this.message });
		}
		if (this.block.type === "text") this.block.text += content.text;
		else this.block.thinking += content.text;
		this.stream.push({ type: `${type}_delta`, contentIndex: this.message.content.length - 1, delta: content.text, partial: this.message });
	}

	private endBlock() {
		if (!this.block) return;
		const content = this.block.type === "text" ? this.block.text : this.block.thinking;
		this.stream.push({ type: `${this.block.type}_end`, contentIndex: this.message.content.length - 1, content, partial: this.message });
		this.block = undefined;
	}

	finish({ stopReason, usage }: Awaited<ReturnType<AntigravitySession["prompt"]>>) {
		if (this.message.stopReason !== "pending") return;
		const raw = record(usage);
		const tokens = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
		const { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens } = raw;
		const hasDetailedUsage = [inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens].some(value => tokens(value) !== undefined);
		if (hasDetailedUsage) {
			const counts = this.message.usage;
			counts.input = tokens(inputTokens) ?? 0;
			counts.output = tokens(outputTokens) ?? 0;
			counts.cacheRead = tokens(cachedReadTokens) ?? 0;
			counts.cacheWrite = tokens(cachedWriteTokens) ?? 0;
			counts.totalTokens = tokens(totalTokens) ?? counts.input + counts.output + counts.cacheRead + counts.cacheWrite;
			const reasoning = tokens(thoughtTokens);
			if (reasoning !== undefined) counts.reasoning = reasoning;
		}
		switch (stopReason) {
			case "end_turn": {
				if (this.deliveredToolResult || this.message.content.some(block => block.type === "text" && block.text.trim())) return this.done("stop");
				return this.fail(new AntigravityError("unavailable"), "Antigravity ended the turn without an answer or a successful LearnHarness tool result.");
			}
			case "max_tokens":
			case "max_turn_requests": return this.done("length");
			case "cancelled": return this.fail(new AntigravityError("aborted"));
			case "refusal": return this.fail(new AntigravityError("unavailable"));
			default: return this.fail(new AntigravityError("incompatible"));
		}
	}

	private done(reason: "stop" | "length" | "toolUse") {
		this.endBlock();
		this.message.stopReason = reason;
		this.stream.push({ type: "done", reason, message: this.message });
		this.stream.end();
	}

	admit(calls: PendingToolCall[]) {
		this.endBlock();
		for (const { id, name, arguments: args } of calls) {
			const toolCall: ToolCall = { type: "toolCall", id, name, arguments: structuredClone(args) };
			const contentIndex = this.message.content.push(toolCall) - 1;
			this.stream.push({ type: "toolcall_start", contentIndex, partial: this.message });
			this.stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: this.message });
		}
		this.done("toolUse");
	}

	fail(cause: unknown, safeMessage?: string) {
		if (this.message.stopReason !== "pending") return;
		const error = new AntigravityError(antigravityErrorCode(cause) ?? "unavailable");
		const reason = error.code === "aborted" ? "aborted" : "error";
		this.message.stopReason = reason;
		this.message.errorMessage = safeMessage ?? error.message;
		markAntigravityError(this.message, error.code);
		this.stream.push({ type: "error", reason, error: this.message });
		this.stream.end();
	}
}

// UI routes and worker bundles may load separate copies of this module.
const parkedKey = Symbol.for("lh.antigravity.parked-prompts");
const root = globalThis as typeof globalThis & { [parkedKey]?: Set<LivePrompt> };
const parked = root[parkedKey] ??= new Set<LivePrompt>();

type Input = { systemPrompt: string; tools: Tool[]; chunks: AcpContent[][] };

class LivePrompt {
	private phase: "setup" | "seeding" | "running" | "parked" | "closed" = "setup";
	private bridge?: ToolBridge;
	private session?: AntigravitySession;
	private setup?: Promise<void>;
	private readonly setupController = new AbortController();
	private closing?: Promise<void>;
	private signal?: AbortSignal;
	private timer?: NodeJS.Timeout;
	private held: PendingToolCall[] = [];
	private contextWindow?: number;

	constructor(private turn: PiTurn, private readonly configuration: unknown, private history: unknown[]) {}

	get sessionId() { return this.turn.options.sessionId; }

	holdsAny(ids: Set<string>) { return this.held.some(call => ids.has(call.id)); }

	match(turn: PiTurn, configuration: unknown, messages: Message[]): ToolResultMessage[] | undefined {
		if (this.phase !== "parked" || this.sessionId !== turn.options.sessionId || !isDeepStrictEqual(configuration, this.configuration)) return;
		const history = acpHistory(messages);
		if (history.length !== this.history.length + this.held.length || !isDeepStrictEqual(history.slice(0, this.history.length), this.history)) return;
		const trailing = messages.filter(message => message.role !== "system").slice(this.history.length);
		if (!trailing.every(message => message.role === "toolResult")) return;
		if (!this.held.every(call => trailing.some(result => result.toolCallId === call.id && result.toolName === call.name))) return;
		return trailing;
	}

	start(input: Input) {
		this.setOwner(this.turn.options.signal);
		if (this.phase === "closed") return;
		const timeoutMs = Math.min(SETUP_TIMEOUT_MS, this.turn.timeoutMs);
		this.arm(timeoutMs);
		this.setup = this.connect(input, timeoutMs);
		void this.setup.then(async () => {
			if (this.phase === "closed") return;
			for (const chunk of input.chunks) this.checkImages(chunk);
			const session = this.session!;
			if (session.contextWindow !== undefined) this.contextWindow = session.contextWindow;
			if (input.chunks.length === 1) {
				this.dispatch();
				const result = await session.prompt(input.chunks[0]!);
				if (this.phase === "running") this.turn.finish(result);
				await this.close(false);
				return;
			}
			await this.runChunked(session, input.chunks);
		}).catch(error => this.fail(error));
	}

	private isStopped(): boolean {
		return this.phase === "closed" || this.signal?.aborted === true;
	}

	private async runChunked(session: AntigravitySession, chunks: AcpContent[][]) {
		this.admitStart("seeding");
		const targetReasoning = session.reasoning;
		const loweredReasoning = isHigherThanLow(targetReasoning) && session.supportsReasoning("low");
		const configTimeoutMs = Math.min(SETUP_TIMEOUT_MS, this.turn.timeoutMs);
		this.bridge?.setAcceptingCalls(false, "Tool calls are disabled during transcript seeding.");
		if (loweredReasoning) {
			this.arm(configTimeoutMs);
			await session.setReasoning("low", configTimeoutMs);
			if (this.isStopped()) return;
		}
		for (let i = 0; i < chunks.length - 1; i++) {
			if (this.isStopped()) return;
			this.arm(Math.min(SEED_TURN_TIMEOUT_MS, this.turn.timeoutMs));
			const seed = await session.prompt(chunks[i]!, { allowTools: false });
			if (this.isStopped()) return;
			assertSeedCompleted(seed.stopReason);
		}
		if (loweredReasoning && targetReasoning) {
			this.arm(configTimeoutMs);
			await session.setReasoning(targetReasoning, configTimeoutMs);
			if (this.isStopped()) return;
		}
		if (this.isStopped()) return;
		this.activateRunning();
		const result = await session.prompt(chunks.at(-1)!, { allowTools: true });
		if (this.phase === "running") this.turn.finish(result);
		await this.close(false);
	}

	private async connect(input: Input, timeoutMs: number) {
		if (input.tools.length) {
			this.bridge = await createToolBridge(input.tools, {
				onCall: () => this.admitPending(),
				onError: () => this.fail(new AntigravityError("incompatible")),
				onCancel: call => { if (this.held.includes(call)) this.fail(new AntigravityError("aborted")); },
			}, "bridge");
		}
		if (this.phase === "closed") return;
		this.session = await openAntigravitySession({
			model: this.turn.model, reasoning: this.turn.options.reasoning, systemPrompt: input.systemPrompt,
			mcpServers: this.bridge ? [this.bridge.acpServer] : [], toolNames: input.tools.map(tool => tool.name),
			signal: this.setupController.signal, timeoutMs,
			onUpdate: update => {
				if (update.sessionUpdate === "usage_update") {
					const size = positiveSafeInt(update.size);
					if (size !== undefined) this.contextWindow = size;
					if (this.phase === "running") this.turn.updateUsage(update);
					return;
				}
				if (this.phase === "running") this.turn.update(update);
				else if (this.phase === "parked" && (update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk")) {
					void this.close();
				}
			},
		});
	}

	resume(turn: PiTurn, messages: Message[], results: ToolResultMessage[]) {
		parked.delete(this);
		this.phase = "setup";
		const held = this.held;
		this.held = [];
		this.turn.owner?.release?.();
		this.turn = turn;
		this.setOwner(turn.options.signal);
		try {
			this.history = structuredClone(acpHistory(messages));
			const answers = held.map(call => {
				const result = results.find(result => result.toolCallId === call.id)!;
				const content = structuredClone(result.content);
				this.checkImages(content);
				return { call, result: { ...result, content } };
			});
			this.dispatch();
			for (const { call, result } of answers) {
				if (!this.bridge!.resolveToolCall(call, result)) throw new AntigravityError("incompatible");
				if (!result.isError) turn.deliveredToolResult = true;
			}
			// Parallel MCP requests that arrived while Pi was executing held calls
			// can be published only on this newly admitted turn.
			this.admitPending();
		} catch (error) { this.fail(error); }
	}

	private checkImages(content: AcpContent[]) {
		if (content.some(block => block.type === "image") && (!this.session?.image || !this.turn.model.input.includes("image"))) {
			throw new AntigravityError("incompatible");
		}
	}

	private admitStart(nextPhase: "seeding" | "running") {
		if (this.signal?.aborted || this.phase === "closed") throw new AntigravityError("aborted");
		this.session!.assertReady();
		this.turn.beforeDispatch?.();
		// Admission can synchronously notify subscribers, including cancellation.
		if (this.signal?.aborted || this.turn.message.stopReason !== "pending") throw new AntigravityError("aborted");
		this.phase = nextPhase;
		if (nextPhase === "running") {
			this.turn.setContextWindow(this.contextWindow);
			this.arm(this.turn.timeoutMs);
		}
		this.turn.start();
	}

	private activateRunning() {
		if (this.signal?.aborted || this.phase === "closed") throw new AntigravityError("aborted");
		this.session!.assertReady();
		this.bridge?.setAcceptingCalls(true);
		this.phase = "running";
		this.turn.setContextWindow(this.contextWindow);
		this.arm(this.turn.timeoutMs);
	}

	private dispatch() {
		this.admitStart("running");
	}

	private admitPending() {
		if (this.phase === "setup" || this.phase === "seeding") { this.fail(new AntigravityError("incompatible")); return; }
		if (this.phase !== "running") return;
		const calls = this.bridge?.getPendingToolCalls();
		if (!calls?.length) return;
		const turn = this.turn;
		const requestSignal = turn.owner?.workerSignal ?? turn.options.signal;
		this.phase = "parked";
		this.held = calls;
		turn.admit(calls);
		this.history.push(...structuredClone(acpHistory([turn.message])));
		if (turn.options.disableContinuation) { void this.close(); return; }
		parked.add(this);
		this.arm(ANTIGRAVITY_IDLE_TIMEOUT_MS);
		offerWorkerContinuation(requestSignal, {
			message: turn.message,
			handoff: owner => {
				if (this.phase !== "parked" || this.turn !== turn) return;
				this.setOwner(owner);
				return () => { if (this.phase === "parked" && this.turn === turn) void this.close(); };
			},
		});
	}

	private readonly abort = () => { if (this.signal) this.fail(interrupted(this.signal)); };

	private setOwner(owner?: AbortSignal) {
		this.signal?.removeEventListener("abort", this.abort);
		const consent = this.turn.owner?.consentSignal;
		this.signal = consent && owner ? AbortSignal.any([consent, owner]) : consent ?? owner;
		this.signal?.addEventListener("abort", this.abort, { once: true });
		if (this.signal?.aborted) this.abort();
	}

	private arm(ms: number) {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.fail(new AntigravityError("timeout")), ms);
		this.timer.unref();
	}

	private fail(error: unknown) {
		if (this.phase === "closed") return;
		this.turn.fail(error);
		void this.close();
	}

	close(cancel = true): Promise<void> {
		if (this.closing) return this.closing;
		this.phase = "closed";
		parked.delete(this);
		clearTimeout(this.timer);
		this.signal?.removeEventListener("abort", this.abort);
		this.turn.owner?.release?.();
		this.setupController.abort();
		this.closing = (async () => {
			// Setup can acquire the bridge or subprocess concurrently with abort.
			await this.setup?.catch(() => {});
			try {
				if (cancel) this.session?.cancel();
			} finally {
				try {
					await this.session?.close();
				} finally {
					// Closing the bridge releases held requests. Stop the agent first.
					await this.bridge?.close();
				}
			}
		})();
		// A caller replacing a parked context awaits cleanup. Fire-and-forget
		// aborts have already delivered their terminal event.
		void this.closing.catch(() => {});
		return this.closing;
	}
}

function referencedCallIds(messages: Message[]): Set<string> {
	const ids = new Set<string>();
	for (const message of messages) {
		if (message.role === "toolResult") ids.add(message.toolCallId);
		if (message.role === "assistant") {
			for (const block of message.content) if (block.type === "toolCall") ids.add(block.id);
		}
	}
	return ids;
}

export function streamAntigravity(
	model: Model<Api>, context: TranscriptContext, options: StreamOptions = {}, beforeDispatch?: () => void, owner?: StreamOwner,
): AssistantMessageEventStream {
	const turn = new PiTurn({ ...model, input: [...model.input] }, { ...options }, beforeDispatch, owner);
	void (async () => {
		const systemPrompt = getCurrentSystemPrompt(context.messages);
		const tools = options.toolChoice === "none" ? [] : getCurrentTools(context.messages).map(toToolDeclaration);
		const configuration = {
			model: JSON.parse(JSON.stringify(model)), reasoning: options.reasoning, systemPrompt, tools,
			binary: process.env.LH_ANTIGRAVITY_BIN, home: process.env.HOME, path: process.env.PATH,
		};
		const stale: LivePrompt[] = [];
		if (parked.size && !options.disableContinuation) {
			const ids = referencedCallIds(context.messages);
			for (const live of parked) {
				if (!live.holdsAny(ids) && (!options.sessionId || options.sessionId !== live.sessionId)) continue;
				const results = live.match(turn, configuration, context.messages);
				if (results) { live.resume(turn, context.messages, results); return; }
				stale.push(live);
			}
		}
		const retiring = stale.map(prompt => prompt.close());
		const input = { systemPrompt, tools, chunks: acpPromptChunks(context.messages) };
		const live = new LivePrompt(turn, configuration, structuredClone(acpHistory(context.messages)));
		if (retiring.length) await Promise.all(retiring);
		live.start(input);
	})().catch(error => { owner?.release?.(); turn.fail(error); });
	return turn.stream;
}
