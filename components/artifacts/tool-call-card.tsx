"use client";

import { ChevronRight } from "lucide-react";
import { useMemo, useState, type KeyboardEvent } from "react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { ACTIVE_PROBLEM_DIAGNOSTIC, QUESTION_TOOLS, toolActivityLabel } from "@/src/core";
import type { ArtifactPartProps, LhViewPart } from "@/src/core";
import { probeDoneRefusal } from "@/components/work-groups";
import { storedReadContent, toolResultImages } from "../stored-read-images";
import { SubmittedImages } from "../submitted-images";

/**
 * The generic tool-call card (sources v1, 2026-09-19): a quiet, collapsed
 * one-liner per synchronous tool call — the tool name plus the headline
 * argument — expandable to the full input and output. The user's spec:
 * "at least the tool name; for read, the file name; everything collapsed
 * by default; not distracting — background stuff." Failed assessment
 * calls omit authored input and output in both the summary and details.
 */

type ToolCallPart = ArtifactPartProps["part"] & Pick<LhViewPart, "errorText">;

const ASSESSMENT_TOOLS = new Set<string>([...QUESTION_TOOLS, "problem", "probe_done"]);

// Pi appends the received arguments, and question refinements quote answer
// values. Keep the validator's diagnostic heading in the learner's trace.
const VALIDATION_HEADING = /^(?:Validation failed for tool|Invalid tool input for tool|Invalid arguments for tool) "[^"\n]+"(?=:)/;

function assessmentDiagnostic(tool: string, error: string): string {
	if (error === `Invalid tool input for tool "${tool}":\n- ${ACTIVE_PROBLEM_DIAGNOSTIC}`) return error;
	const heading = error.match(VALIDATION_HEADING)?.[0];
	if (heading) return heading;
	// Unknown validator formats may still quote or serialize authored input.
	return /[\r\n"{}[\]]/.test(error) ? "Tool input could not be validated." : error;
}

/** The collapsed headline argument per tool: path for read/ls/show_image, pattern for
 *  find/grep — shown as given, never resolved (the absolute path lands in
 *  the expanded view when present in the output). */
function headlineArg(tool: string, input: unknown): string {
	const inp = (input ?? {}) as Record<string, unknown>;
	if (tool === "read" || tool === "ls" || tool === "show_image") {
		const p = typeof inp.path === "string" && inp.path.length > 0 ? inp.path : "~";
		return p;
	}
	if (typeof inp.pattern === "string") return inp.pattern;
	// list_propositions: the session id is the call's subject — the
	// collapsed line reads "list_propositions chat_…". Shown as given
	// (the id is exactly what list_sessions reported to the model).
	if (tool === "list_propositions" && typeof inp.session === "string" && inp.session.length > 0) {
		return inp.session;
	}
	return "";
}

/** Render existing output text and metadata without interpreting it as an image. */
function outputText(output: unknown): string | null {
	if (output == null) return null;
	if (typeof output === "string") return output;
	if (typeof output === "object" && "text" in (output as Record<string, unknown>)) {
		const o = output as { text?: unknown; images?: unknown[] };
		const text = typeof o.text === "string" ? o.text : null;
		const n = Array.isArray(o.images) ? o.images.length : 0;
		return n > 0 ? `${text ?? ""}\n[${n} image${n > 1 ? "s" : ""} attached to the model]`.trim() : text;
	}
	try {
		return JSON.stringify(output, null, 2);
	} catch {
		return String(output);
	}
}

export function ToolCallCard({ part }: ArtifactPartProps) {
	const p = part as ToolCallPart;
	const tool = p.type.replace(/^tool-/, "");
	const refusal = probeDoneRefusal(p);
	const error = typeof refusal?.error === "string" ? refusal.error : p.errorText;
	const failed = !!refusal || p.state === "output-error" || typeof error === "string";
	// Rejected plugin poses have no accepted snapshot to identify the tool.
	const authoredInput = !!p.input && typeof p.input === "object" && ("modelSolution" in p.input || "payload" in p.input || "correctAnswer" in p.input);
	const redact = failed && (ASSESSMENT_TOOLS.has(tool) || authoredInput);
	const input = redact ? undefined : p.input;
	const arg = headlineArg(tool, input);
	return <ToolCallTrace key={tool === "read" ? JSON.stringify([p.toolCallId, arg]) : undefined}
		part={p} tool={tool} arg={arg} input={input} error={error} failed={failed} redact={redact} />;
}

/** Tab remains the app's field-cycle shortcut. Walk the opened READ previews
 * locally from its summary instead, without sending keys to a waiting check. */
function readTraceKey(event: KeyboardEvent<HTMLDetailsElement>) {
	if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
	const summary = event.currentTarget.querySelector("summary");
	if (!summary) return;
	const controls = [summary, ...event.currentTarget.querySelectorAll("button")];
	const index = controls.findIndex(control => control === event.target);
	if (index < 0) return;
	if (event.key === "Enter" || event.key === " ") {
		event.stopPropagation(); // Keep native activation for the focused summary/button.
		return;
	}
	if (controls.length === 1 || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
	event.preventDefault();
	event.stopPropagation();
	controls[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
}

function ToolCallTrace({ part: p, tool, arg, input, error, failed, redact }: {
	part: ToolCallPart; tool: string; arg: string; input: unknown; error?: string; failed: boolean; redact: boolean;
}) {
	const [open, setOpen] = useState(false);
	const live = p.state === "input-streaming";
	const readContent = tool === "read" && !failed && p.state === "output-available" ? storedReadContent(p) : undefined;
	const hasReadImage = Array.isArray(readContent) && readContent.some(block => block?.type === "image");
	const images = useMemo(() => open ? toolResultImages(readContent) : [], [open, readContent]);
	const filename = arg !== "~" ? arg.split(/[\\/]/).pop() || "Image" : "Image";
	const out = redact ? null : outputText(p.output) ?? (images.length > 0
		? readContent?.flatMap(block => block?.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n") || null
		: null);
	return (
		<details
			data-testid={live ? "live-tool-card" : "tool-call-card"}
			data-tool={tool}
			className="group my-1 min-w-0 w-full max-w-2xl select-none"
			onToggle={tool === "read" ? event => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); } : undefined}
			onKeyDown={hasReadImage ? readTraceKey : undefined}
		>
			<summary aria-keyshortcuts={images.length > 0 ? "ArrowDown ArrowUp" : undefined}
				className="flex cursor-pointer list-none items-center gap-2 text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
				{live ? <><BrailleSpinner label={toolActivityLabel(tool)} /><Shimmer duration={1} className="shrink-0 text-xs">{toolActivityLabel(tool)}</Shimmer></> : (
					<span className={`shrink-0 font-medium uppercase tracking-wide ${failed ? "text-error" : ""}`}>{tool}</span>
				)}
				{arg && <span className="truncate">{arg}</span>}
				<ChevronRight className="size-3 shrink-0 opacity-50 transition-transform group-open:rotate-90" />
			</summary>
			<div className="mt-2 space-y-2 rounded-xl border bg-card p-3 text-xs">
				{input != null && (
					<div>
						<div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">
							{live ? "Input (streaming)" : "Input"}
						</div>
						<pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-xs leading-relaxed">
							{JSON.stringify(input, null, 2)}
						</pre>
					</div>
				)}
				{typeof error === "string" ? (
					<div>
						<div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">
							Error
						</div>
						<pre className="whitespace-pre-wrap break-all font-mono text-xs text-error">
							{redact ? assessmentDiagnostic(tool, error) : error}
						</pre>
					</div>
				) : out != null ? (
					<div>
						<div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">
							Output
						</div>
						<pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-xs leading-relaxed">
							{out}
						</pre>
					</div>
				) : (
					live && (
						<div className="text-muted-foreground italic">running…</div>
					)
				)}
				{images.length > 0 && <SubmittedImages images={images}
					labels={images.map((_, index) => images.length === 1 ? filename : `${filename} (${index + 1})`)} />}
			</div>
		</details>
	);
}
