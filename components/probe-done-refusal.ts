import { type LhViewPart } from "@/src/core";


export function probeDoneRefusal(part: Pick<LhViewPart, "type" | "output">): { ok: unknown; error?: unknown } | undefined {
	const { output } = part;
	if (part.type === "tool-probe_done" && output !== null && typeof output === "object" && "ok" in output && output.ok === false) return output;
}
