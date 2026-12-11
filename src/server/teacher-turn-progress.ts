import type { AgentEvent } from "@earendil-works/pi-agent-core";
import { userFacingTextOf, type LhMessage } from "../core/native-messages.ts";
import type { TeacherCheckpoint, TeacherCheckpointWriter } from "./teacher-recovery-journal.ts";

// A second crash can fall between publishing recovered prose and starting the
// next journal. Accept exactly our own promoted suffix, never a later answer.
const prefixId = (cp: TeacherCheckpoint) => `recovered_${cp.token}`;
const prefixModel = (uncertain: boolean) => uncertain ? "interrupted-teacher-tool" : "interrupted-teacher";
export function uncertainPrefix(message?: LhMessage): boolean {
	return message?.role === "assistant" && message.provider === "synthetic" && message.model === prefixModel(true);
}
export function matchesTeacherBase(cp: TeacherCheckpoint, messages: readonly LhMessage[]): boolean {
	if (!cp.base.every((id, i) => messages[i]?.id === id)) return false;
	const last = messages.at(-1);
	return messages.length === cp.base.length || (messages.length === cp.base.length + 1 &&
		last?.id === prefixId(cp) && last.role === "assistant" && last.provider === "synthetic" && last.model === prefixModel(cp.uncertain));
}
export function recoveredPrefix(cp: TeacherCheckpoint): LhMessage | undefined {
	if (!cp.text && !cp.uncertain) return;
	return {
		role: "assistant", id: prefixId(cp), api: "faux", provider: "synthetic", model: prefixModel(cp.uncertain), timestamp: Date.now(),
		content: [{ type: "text", text: [cp.text, cp.uncertain ? "A tool action was interrupted. Its outcome is unknown." : ""].filter(Boolean).join("\n\n") }], stopReason: "stop",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	};
}

/** Pi updates are full snapshots, not deltas. Only learner-facing prose
 * survives; never save thinking, arbitrary tool arguments, or tool results.
 * Tool outcomes aren't canonical until settlement, so uncertainty is sticky. */
export class TeacherTurnProgress {
	private writer?: TeacherCheckpointWriter;
	private completed = "";
	private latest = "";
	private lastSave = 0;
	private timer?: ReturnType<typeof setTimeout>;
	private last = "";
	private uncertain = false;
	arm(writer: TeacherCheckpointWriter, uncertain: boolean) {
		this.writer = writer;
		if (uncertain) this.beforeTool();
	}
	private flush() {
		clearTimeout(this.timer);
		this.timer = undefined;
		if (this.writer && this.latest !== this.last) {
			this.writer.save(this.latest, this.uncertain);
			this.last = this.latest;
			this.lastSave = Date.now();
		}
	}
	private beforeTool() {
		if (!this.writer) throw new Error("Teacher tool attempted without a durable checkpoint");
		if (!this.uncertain) {
			this.writer.save(this.latest, true); // synchronous barrier before SDK execution
			this.uncertain = true;
			this.last = this.latest;
		}
		this.flush();
	}
	event = (event: AgentEvent) => {
		if (event.type === "tool_execution_start") this.beforeTool();
		if (!this.writer || (event.type !== "message_update" && event.type !== "message_end") || event.message.role !== "assistant") return;
		const current = userFacingTextOf(event.message.content).join("\n\n");
		this.latest = [this.completed, current].filter(Boolean).join("\n\n");
		if (event.type === "message_end") this.completed = this.latest;
		// Don't fsync a full transcript for every token. Save the first change
		// immediately, then coalesce partials; boundaries always flush inline.
		const remaining = 100 - (Date.now() - this.lastSave);
		if (event.type === "message_end" || remaining <= 0) this.flush();
		else if (this.latest !== this.last && !this.timer) {
			this.timer = setTimeout(() => {
				try { this.flush(); } catch { console.error("[teacher-recovery] Unable to save partial text"); }
			}, remaining);
			this.timer.unref();
		}
	};
	clear = () => {
		clearTimeout(this.timer);
		this.writer?.clear();
		this.writer = undefined;
	};
}
