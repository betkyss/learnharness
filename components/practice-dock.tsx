"use client";

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ViewReaderRef } from "./session-view-readers";
import { ArrowUpIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { InlineDictationIndicator, joinDictation, MobileDictationButton, MobileDictationError, useDictationTarget, type Dictation } from "@/components/dictation";
import { useEnterSubmits } from "@/components/enter-submits";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { PathInput } from "@/components/path-input";
import { clearTextDraft, readTextDraft, writeTextDraft } from "./text-draft-storage";
import { teaserText } from "@/components/question-dock";
import type { PrepareThinkingSubmission } from "./plugin-submission-adapters";
import { cn } from "@/lib/utils";

/**
 * The practice dock (practice sessions, owner design 2026-10-04): an
 * ACTIVE problem replaces the chat composer — the persistent bottom blob
 * morphs into the problem. The agent's statement above; the learner's
 * half below — "Your thinking", a labeled field with ONE Send button
 * (owner round 2, 2026-10-05): Enter sends, Shift+Enter makes a newline.
 * There are no lanes — whether a submission claims an answer is apparent
 * from the thinking itself; the agent reads it. One problem may carry
 * many submissions; each starts a turn.
 *
 * Collapse (scroll-up → slim bar) is owned by the DockOverlay; this
 * component is content only, and the expanded form stays MOUNTED while
 * collapsed (hidden) so a half-written trace survives scrolling.
 *
 * The commitment (modelSolution, decisionPoints, …) rides the tool call's
 * arguments and is NOT rendered here — only the statement is the
 * learner's. Esc dismisses the problem (the layered-Esc chain; the
 * confirm dialog then the silent route) — claimed by the page, not here.
 */

export interface PracticeDockProps {
	viewReader?: ViewReaderRef<string>;
	/** The active problem's tool-call id (submissions target it). */
	problemCallId: string;
	draftKey?: string;
	/** The pose's arguments — only the statement is the learner's (the
	 *  mode badge would edge toward announcing the target; dropped). */
	input: { statement: string };
	/** Collapse state, owned by the DockOverlay. */
	expanded: boolean;
	onExpand: () => void;
	/** Explicit collapse back to the compact strip. */
	onCollapse?: () => void;
	/** Built-in dictation controller for mobile (<768px) where desktop StatsBar is hidden. */
	dictation?: Dictation;
	/** text — POST {type:"thinking"} (one lane; the register is read from the text). */
	onSubmit: (text: string) => void;
	onPrepareSubmission?: PrepareThinkingSubmission;
	/** Host-owned alternative editor. The native statement/thinking/controls stay shared. */
	customInput?: {
		editor: ReactNode;
		thinking: string;
		onThinkingChange(value: string): void;
		ready: boolean;
		prepare: PrepareThinkingSubmission;
	};
	hasPendingInput?: boolean;
	preparing?: boolean;
	/** Escape in the thinking field stops dictation (threaded from the page). */
	onEscape?: () => void;
	/** Compaction is running for this chat (owner round 14): the thinking
	 *  POST would block on the server's compaction gate — disable submit
	 *  and say so in the hint row. The server registry is the real gate;
	 *  this is the affordance. */
	compactionRunning?: boolean;
}

export function PracticeDock({ viewReader, problemCallId, draftKey, input, expanded, onExpand, onCollapse, dictation, onSubmit, onPrepareSubmission, customInput, hasPendingInput = false, preparing = false, onEscape, compactionRunning = false }: PracticeDockProps) {
	const controller = useOptionalInteractionLayers();
	const rootRef = useRef<HTMLElement>(null);
	const [nativeThinking, setNativeThinking] = useState("");
	const custom = useRef(customInput); custom.current = customInput;
	const thinking = customInput ? customInput.thinking : nativeThinking;
	const setThinking = useCallback((value: string, persist = true) => {
		if (persist && draftKey) writeTextDraft(draftKey, value);
		if (custom.current) custom.current.onThinkingChange(value);
		else setNativeThinking(value);
	}, [draftKey]);
	// Ref MIRRORS the field ("nothing gets lost", the question-dock
	// discipline): a submit resuming after `await finishDictation()` reads
	// the tail, never a stale closure.
	const thinkingRef = useRef(thinking); thinkingRef.current = thinking;
	const editRevision = useRef(0);
	useLayoutEffect(() => {
		const saved = draftKey ? readTextDraft(draftKey) : "";
		if (saved) {
			thinkingRef.current = saved;
			setThinking(saved, false);
		}
	}, [draftKey, setThinking]);
	useLayoutEffect(() => {
		if (!viewReader) return;
		const read = () => thinkingRef.current;
		viewReader.current = read;
		return () => { if (viewReader.current === read) viewReader.current = null; };
	}, [viewReader]);

	useDictationTarget(
		useCallback(
			(t: string) => {
				const v = joinDictation(thinkingRef.current, t);
				thinkingRef.current = v; editRevision.current++;
				setThinking(v);
			},
			[setThinking],
		),
		true,
	);

	useLayoutEffect(() => { viewReader?.changed?.(); }, [viewReader, thinking]);
	const submit = () => {
		if (compactionRunning || preparing) return;
		const prepare = customInput?.prepare ?? onPrepareSubmission;
		if (prepare) {
			if (customInput ? !customInput.ready : (!thinkingRef.current.trim() && !hasPendingInput)) return;
			let capturedRevision = editRevision.current;
			let capturedText = "";
			prepare(() => {
				capturedRevision = editRevision.current;
				capturedText = thinkingRef.current;
				return customInput ? capturedText : capturedText.trim();
			}, captured => {
				if ((customInput ? capturedText : capturedText.trim()) !== captured) return;
				if (draftKey) clearTextDraft(draftKey, capturedText);
				if (editRevision.current === capturedRevision) { thinkingRef.current = ""; setThinking("", false); }
			});
			return;
		}
		const text = thinkingRef.current.trim();
		if (text.length === 0) return;
		thinkingRef.current = "";
		setThinking("");
		onSubmit(text);
	};

	/* ENTER SUBMITS FROM ANYWHERE (owner round 6, 2026-10-05): dictation
	 * means the field is often never focused — the window-level Enter
	 * (typing surfaces and buttons excluded) submits the trace. Mounted
	 * while the dock is — collapsed bar included (the trace survives). */
	useEnterSubmits(submit, rootRef);

	/* ── the collapsed bar ── */
	const bar = (
			<button
				ref={element => { if (!customInput) rootRef.current = element; }}
				type="button"
				data-testid="practice-dock-bar"
				onClick={onExpand}
				className="flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-left text-sm text-muted-foreground transition-colors hover:text-foreground"
			>
				<ChevronRightIcon className="size-4 shrink-0 rotate-90" />
				<span className="font-medium">Problem</span>
				<span className="min-w-0 flex-1 truncate">{typeof input.statement === "string" ? teaserText(input.statement) : input.statement}</span>
			</button>
		);
	if (!expanded && !customInput) return bar;

	/* ── the expanded form ── */
	return (
		<div ref={element => { rootRef.current = element; }} data-testid="practice-dock" data-problem={problemCallId} className="relative">
			{!expanded && bar}
			<div hidden={!expanded}>
			{onCollapse && (
				<button
					type="button"
					data-testid="practice-dock-collapse"
					aria-label="Collapse problem"
					title="Hide problem"
					onClick={onCollapse}
					className="absolute right-2.5 top-2 z-10 flex items-center gap-1 rounded-full border border-border/70 bg-card/90 px-2.5 py-1 max-md:min-h-8 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur transition-colors hover:bg-accent hover:text-foreground active:bg-accent"
				>
					<ChevronDownIcon className="size-3.5" aria-hidden />
					<span>Hide</span>
				</button>
			)}
			{/* The agent's half: the 'Problem' eyebrow (mirroring the quiz
			    cards' label row — owner round, 2026-10-05) + the statement,
			    markdown + LaTeX rendered, capped by the measured column
			    (--dock-max-h; the old fixed 40vh cut long problems short). */}
			<details data-dock-scroll-area="" className="practice-problem max-h-[var(--dock-max-h,40vh)] overflow-y-auto px-4 pt-3 pb-2">
				<summary className="cursor-pointer text-sm text-muted-foreground"><span className="font-medium">Problem</span><span className="ml-2">{typeof input.statement === "string" ? teaserText(input.statement) : input.statement}</span></summary>
				<div className="lh-prose">
					<ToolContentResponse>{input.statement}</ToolContentResponse>
				</div>
			</details>

			{customInput?.editor}

			{/* The learner's half: Enter SENDS (owner round 2, 2026-10-05);
			    Shift+Enter makes a newline — less to decide about. */}
			{(() => {
				const canSubmitPractice = !(customInput ? !customInput.ready : (!thinking.trim() && !hasPendingInput)) && !compactionRunning && !preparing;
				const dictationActive = Boolean(dictation?.active);
				return (
					<div
						data-testid="practice-thinking-field"
						data-mobile-pill="true"
						data-recording={dictationActive ? "true" : undefined}
						className="m-1.5 max-md:m-2 rounded-md max-md:rounded-[24px] border border-border/70 max-md:border-border bg-background/60 max-md:bg-card transition-colors focus-within:border-primary/50"
					>
						<div className="px-2.5 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground max-md:hidden">
							YOUR THINKING
						</div>
						{dictation && <MobileDictationError dictation={dictation} />}
						<div className="max-md:flex max-md:min-h-12 max-md:items-end max-md:gap-0.5 max-md:px-1.5 max-md:py-0.5">
							{dictationActive && dictation && (
								<div className="flex min-w-0 flex-1 items-center md:hidden">
									<InlineDictationIndicator dictation={dictation} testId="practice-dictation-indicator" />
								</div>
							)}
							<PathInput
								value={thinking}
								onValueChange={(value) => {
									thinkingRef.current = value; editRevision.current++;
									setThinking(value);
								}}
								data-mobile-placeholder="Your thinking…"
								onKeyDown={(e) => {
									if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
									// Esc ends dictation — stopPropagation claims it (the
									// keyboard machine) so the window chain doesn't also fire.
									if (e.key === "Escape" && onEscape) {
										controller?.claimEscape(e);
										e.preventDefault();
										e.stopPropagation();
										onEscape();
										return;
									}
									// Enter SENDS — the single lane (owner round 2, 2026-10-05);
									// Shift+Enter is the newline, ⌘/Ctrl+Enter the chord too.
									if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
										e.preventDefault();
										submit();
									}
								}}
								placeholder="Work here, think out loud."
								className={cn(
									"field-sizing-content lh-input max-h-64 min-h-16 w-full resize-none bg-transparent px-2.5 pb-2 outline-none placeholder:text-muted-foreground",
									"max-md:max-h-32 max-md:min-h-11 max-md:w-auto max-md:min-w-0 max-md:flex-1 max-md:px-2.5 max-md:py-2.5 max-md:leading-6",
									dictationActive && "max-md:hidden",
								)}
							/>
							{/* The submit row (owner round 4, 2026-10-05): IDENTICAL to the
							    question dock's — hint left, the SAME Button (h-9, px-3.5),
							    one p-1 row. On mobile, unified 48px pill with mic + circular arrow. */}
							<div className="flex items-center justify-between gap-2 p-1 max-md:shrink-0 max-md:gap-0.5 max-md:p-0">
								<span aria-hidden className="hidden pl-1.5 text-xs text-muted-foreground md:inline [@media(hover:none)_and_(pointer:coarse)]:hidden">
									{compactionRunning ? "compacting session…" : "↵ submits · ⇧↵ newline"}
								</span>
								{dictation && (
									<MobileDictationButton
										dictation={dictation}
										disabled={compactionRunning || preparing}
										testId="practice-dictation-toggle"
										className="md:hidden"
									/>
								)}
								<Button
									type="button"
									data-testid="practice-send"
									aria-label={customInput ? "Submit" : "Submit thinking"}
									disabled={!canSubmitPractice}
									onClick={() => submit()}
									className="ml-auto h-9 shrink-0 rounded-sm px-3.5 text-sm font-medium max-md:ml-0 max-md:size-11 max-md:rounded-full max-md:bg-transparent max-md:p-0 max-md:hover:bg-transparent max-md:disabled:opacity-100"
								>
									<span className="max-md:hidden">{customInput ? "Submit" : "Submit thinking"}</span>
									<span
										className={cn(
											"flex size-9 items-center justify-center rounded-full transition-colors md:hidden",
											canSubmitPractice
												? "bg-primary text-primary-foreground"
												: "bg-secondary text-muted-foreground/70",
										)}
									>
										<ArrowUpIcon className="size-[18px]" aria-hidden />
									</span>
								</Button>
							</div>
						</div>
					</div>
				);
			})()}
			</div>
		</div>
	);
}
