import { isDeepStrictEqual } from "node:util";
import { record } from "./process.ts";

type Row = Record<string, unknown>;
type NativeCall = { name: string; args: unknown; rawInput: unknown; pending: boolean };

/** agy emits the resolved, namespaced tool name as a separate native field
 * in both tool_call and the permission request. A display title or a value
 * in the model's arguments cannot substitute for that resolved identity. */
export class AcpPermissions {
	private readonly names: Set<string>;
	private readonly seen = new Set<string>();
	private readonly calls = new Map<string, NativeCall>();
	private sessionId?: string;
	private allowTools = true;

	constructor(toolNames: readonly string[]) {
		this.names = new Set(toolNames.map(name => "mcp_learnharness_" + name));
	}

	start(sessionId: string, allowTools = true): void {
		this.sessionId = sessionId;
		this.allowTools = allowTools;
		if (!allowTools) this.calls.clear();
	}

	observe(sessionId: string, update: Row): void {
		const id = update.toolCallId;
		if (!this.allowTools || sessionId !== this.sessionId || typeof id !== "string" || !id) return;
		if (update.sessionUpdate === "tool_call") {
			if (this.seen.has(id)) { this.calls.delete(id); return; }
			this.seen.add(id);
			if (update.status === "in_progress" && update.kind === "other" && typeof update.name === "string" && this.names.has(update.name) && "args" in update && "rawInput" in update) {
				this.calls.set(id, { name: update.name, args: structuredClone(update.args), rawInput: structuredClone(update.rawInput), pending: false });
			}
			return;
		}
		if (update.sessionUpdate !== "tool_call_update") return;
		const call = this.calls.get(id);
		if (!call) return;
		if (update.status === "pending" && matches(call, update)) call.pending = true;
		else this.calls.delete(id);
	}

	answer(method: string, params: Row): unknown {
		if (method !== "session/request_permission") return undefined;
		if (!this.allowTools) return { outcome: { outcome: "cancelled" } };
		const tool = record(params.toolCall);
		const id = tool.toolCallId;
		const call = typeof id === "string" ? this.calls.get(id) : undefined;
		const once = Array.isArray(params.options) ? params.options.map(record).filter(option => option.kind === "allow_once") : [];
		if (this.sessionId && params.sessionId === this.sessionId && call?.pending && typeof id === "string" &&
			tool.status === "pending" && matches(call, tool) && once.length === 1 && typeof once[0]?.optionId === "string" && once[0].optionId) {
			this.calls.delete(id);
			return { outcome: { outcome: "selected", optionId: once[0].optionId } };
		}
		return { outcome: { outcome: "cancelled" } };
	}
}

function matches(call: NativeCall, candidate: Row): boolean {
	return candidate.kind === "other" && candidate.name === call.name &&
		isDeepStrictEqual(candidate.args, call.args) && isDeepStrictEqual(candidate.rawInput, call.rawInput);
}
