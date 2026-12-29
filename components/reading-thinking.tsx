"use client";

import { DockFieldRow, dockFieldActions, dockFieldFrame, dockFieldInput } from "./dock-input-controls";

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { InlineDictationIndicator, joinDictation, MobileDictationButton, MobileDictationError, useDictationTarget, type Dictation } from "@/components/dictation";
import { cn } from "@/lib/utils";
import { composingQuestionKey, pluginQuestionKeySuppressed } from "./plugin-question-keys";
import { PathInput } from "@/components/path-input";
import { LearnerImageStrip, useLearnerImageClipboard } from "./learner-image-clipboard";
import type { ClipboardImageDraft } from "./clipboard-images";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";

/**
 * The reading-thinking field (owner design 2026-10-03, "two questions per
 * teaching unit"): a quiet textarea for thinking WHILE READING the
 * teaching prose — the same transfer channel the question dock's "Your
 * thinking" gives the answer, opened one phase earlier. It mounts while a
 * teach-phase check waits behind its reveal (the same cue that collapses
 * the check), rides the check answer as the SEPARATE `readingThinking`
 * channel (never conflated with the quiz thinking), and disappears with
 * the question.
 *
 * Dictation: while the check sits UNREVEALED this field is the primary
 * target (the dock releases its claim — dictated reading-thoughts land
 * here, not in the hidden quiz field); once the learner reveals the
 * check, the dock reclaims and this field is plain typing.
 */
export function ReadingThinkingField({
	imageDraft,
	onImageDraftChange,
	sessionControl,
	value,
	revision,
	onChange,
	onEscape,
	onOpen,
	claim,
	inputRef,
	dictation,
	onDictationStart,
}: {
	imageDraft?: ClipboardImageDraft;
	/** Refresh the owner that renders both native question image fields. */
	onImageDraftChange?: () => void;
	sessionControl?: React.ReactNode;
	value: string;
	revision: number;
	onChange: (v: string) => void;
	/** Esc in the field stops dictation (threaded from the page's hook). */
	onEscape?: () => void;
	/** The check waits CLOSED — Enter opens it (owner, keyboard round
	 *  2026-10-06). The caller finishes any live dictation FIRST (the
	 *  flush lands here — the field is the live claim), then reveals.
	 *  Absent = the check is open: Enter keeps the dumping convention. */
	onOpen?: () => void;
	/** Primary dictation claim — true while the check is behind its reveal. */
	claim: boolean;
	inputRef?: RefObject<HTMLDivElement | null>;
	/** Dictation for the active input. */
	dictation?: Dictation;
	/** Notifies DockOverlay that this field explicitly initiated the active dictation run. */
	onDictationStart?: () => void;
}) {
	const controller = useOptionalInteractionLayers();
	const clipboard = useLearnerImageClipboard(Boolean(imageDraft), imageDraft, "readingThinking", onImageDraftChange);
	const [draft, setDraft] = useState(value);
	// Appends may arrive back-to-back before React commits. Like Chat's
	// submit mirror, this ref includes every edit synchronously.
	const draftRef = useRef(value);
	useLayoutEffect(() => { draftRef.current = value; setDraft(value); }, [revision, value]);
	const applyDraft = useCallback((next: string) => {
		draftRef.current = next;
		setDraft(next);
		onChange(next);
	}, [onChange]);
	const appendDictated = useCallback((text: string) => applyDraft(joinDictation(draftRef.current, text)), [applyDraft]);
	useDictationTarget(appendDictated, claim);
	const handleToggleDictation = useCallback(() => {
		if (!dictation) return;
		if (dictation.active) {
			dictation.stop();
			return;
		}
		onDictationStart?.();
		// Target this field explicitly under id:"main" so dictation works even after
		// the check is expanded AND finishDictation() flushes before submitting.
		dictation.toggleFor({ id: "main", append: appendDictated });
	}, [dictation, onDictationStart, appendDictated]);
	const dictationActive = Boolean(dictation?.active);
	return (
		<div
			data-testid="reading-thinking-field"
			data-lh-flash-box=""
			data-mobile-pill="true"
			data-recording={dictationActive ? "true" : undefined}
			className={cn("pointer-events-auto mb-2", dockFieldFrame)}
		>
			<div className="sr-only">
				Thinking while reading
			</div>
			{imageDraft && <LearnerImageStrip clipboard={clipboard} />}
			{dictation && <MobileDictationError dictation={dictation} />}
			<DockFieldRow value={draft} recording={dictationActive}>
				{dictationActive && dictation && (
					<div className="flex min-w-0 flex-1 items-center">
						<InlineDictationIndicator dictation={dictation} testId="reading-dictation-indicator" />
					</div>
				)}
				<PathInput
					ref={inputRef}
					onPasteImages={imageDraft ? clipboard.onPasteImages : undefined}
					value={draft}
					onValueChange={applyDraft}
					data-composer-editor=""
					data-mobile-placeholder="Thinking while reading…"
					onKeyDown={(e) => {
						if (composingQuestionKey(e) || pluginQuestionKeySuppressed(e)) return;
						if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
						if (e.key === "Escape") {
							controller?.claimEscape(e);
							// Esc stops dictation (the strip's rule) — claimed so the
							// window chain doesn't also read it as abort-turn.
							e.preventDefault();
							e.stopPropagation();
							onEscape?.();
							return;
						}
						// ENTER OPENS THE WAITING CHECK (owner, keyboard round
						// 2026-10-06): while the check sits closed, plain Enter
						// (and the universal ⌘/Ctrl+Enter) opens it — the dictation
						// flush lands HERE first via the caller's finishDictation,
						// so spoken thoughts ride along. Shift+Enter stays a newline.
						if (e.key === "Enter" && onOpen !== undefined && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							e.stopPropagation();
							onOpen();
							return;
						}
						// The dock's dumping convention: plain Enter is a newline.
						// No submit button here — the check's own submit is this
						// field's carrier — so ⌘↵ just blurs.
						if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							e.currentTarget.blur();
						}
					}}
					placeholder="Whatever comes to mind as you read."
					className={cn(
						dockFieldInput,
						dictationActive && "hidden",
					)}
				/>
				<div data-composer-trailing="" className={dockFieldActions}>
					{sessionControl}
					{dictation && (
						<MobileDictationButton
							dictation={dictation}
							onToggle={handleToggleDictation}
							testId="reading-dictation-toggle"
						/>
					)}
				</div>
			</DockFieldRow>
		</div>
	);
}
