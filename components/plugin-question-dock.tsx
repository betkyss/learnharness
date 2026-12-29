"use client";

import { DockInputSettings, dockFieldActions, dockFieldFrame, dockFieldInput, DockFieldRow, dockSubmitButton } from "./dock-input-controls";
import { composerSendAccent } from "./mobile-composer-layout";
import { LoadingIndicator } from "./braille-spinner";

import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type RefObject } from "react";
import type { ChatInput } from "@/src/core";
import { pluginQuestionNeedsReveal, pluginQuestionOccurrenceKey, type PluginSavedQuestionSnapshot } from "@/src/core";
import type { PluginQuestionDraft } from "./session-core";
import type { QuestionRendererRegistration } from "./plugin-manager";
import { useEditorWidthPreference, type EditorWidthPreference } from "./plugin-editor-width";
import { ArrowUpIcon, ChevronDownIcon } from "lucide-react";
import { QuestionDockBar } from "./question-dock";
import { PathInput } from "./path-input";
import { chatTextDraftKey, readTextDraft, writeTextDraft } from "./text-draft-storage";
import { finishDictation, InlineDictationIndicator, joinDictation, MobileDictationButton, MobileDictationError, usePluginQuestionDictationTarget, type Dictation } from "./dictation";
import { cn } from "@/lib/utils";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible, isShownOnPage } from "./plugin-input-focus";
import { useEnterSubmits } from "./enter-submits";
import { ownPluginQuestionKeys, composingQuestionKey, pluginQuestionKeySuppressed } from "./plugin-question-keys";
import { createQuestionEditorLease, type QuestionEditorLease } from "./plugin-question-editor";
import { PluginQuestionPresentation, questionMountContext, questionRendererMatches } from "./plugin-question-slots";
import type { PreparePluginQuestionSubmission } from "./plugin-submission-adapters";
import { Button } from "./ui/button";
import { flashFocus } from "./arrival-flash";

const keyOf = (snapshot: PluginSavedQuestionSnapshot) => pluginQuestionOccurrenceKey(snapshot.occurrence);

interface PluginQuestionDockProps {
	viewReader?: import("./session-view-readers").ViewReaderRef<{ available: boolean }>;
	widthPreference?: EditorWidthPreference;
	snapshot: PluginSavedQuestionSnapshot; chatId: string; draft: PluginQuestionDraft; expanded: boolean; reveal: boolean; onExpand(): void;
	onCollapse?: () => void;
	dictation?: Dictation;
	dictationDisabled?: boolean;
	prepareSubmission?: PreparePluginQuestionSubmission;
	ready: boolean; reconciliation: "ready" | "syncing" | "failed"; available: boolean; dismissOnly?: boolean; readOnly?: boolean; readingRef: RefObject<HTMLDivElement | null>;
	onMicAvailable(available: boolean): void; send(input: ChatInput): Promise<boolean>; dismiss(): Promise<void>;
}
/** Host-owned dock chrome around the registered question and editor mounts. */
export function PluginQuestionDockContent({ viewReader, widthPreference, snapshot, chatId, draft, expanded, reveal, onExpand, onCollapse, dictation, dictationDisabled = false, ready: actionReady, reconciliation, available, dismissOnly: onlyDismiss, readOnly, readingRef, onMicAvailable, send, dismiss, registration: candidate, prepareSubmission }: PluginQuestionDockProps & { registration?: QuestionRendererRegistration }) {
	const registration = questionRendererMatches(snapshot, candidate) ? candidate : undefined;
	const ready = actionReady && !readOnly;
	const dismissOnly = onlyDismiss || readOnly;
	const controller = useOptionalInteractionLayers();
	const root = useRef<HTMLDivElement>(null);
	const editor = useRef<HTMLDivElement>(null);
	const thinking = useRef<HTMLDivElement>(null);
	const lease = useRef<QuestionEditorLease | null>(null);
	const leaseRegistration = useRef(registration);
	const leaseKey = useRef(keyOf(snapshot));
	const [failed, setFailed] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [, render] = useReducer(n => n + 1, 0);
	const latch = useRef(false);
	const current = useRef({ snapshot, draft, expanded, reveal, ready, reconciliation, available, registration, failed, dismissOnly });
	current.current = { snapshot, draft, expanded, reveal, ready, reconciliation, available, registration, failed, dismissOnly };
	useLayoutEffect(() => {
		if (!viewReader) return;
		const read = () => { const now = current.current; return { available: now.available && !!now.registration && !now.failed }; };
		viewReader.current = read;
		return () => { if (viewReader.current === read) viewReader.current = null; };
	}, [viewReader]);
	useLayoutEffect(() => { viewReader?.changed?.(); }, [viewReader, draft.answer, draft.thinking, draft.readingThinking, failed, available, registration]);
	const key = pluginQuestionOccurrenceKey(snapshot.occurrence);
	const thinkingDraftKey = chatTextDraftKey(chatId, "plugin-thinking", key);
	useLayoutEffect(() => {
		const saved = snapshot.showThinking ? readTextDraft(thinkingDraftKey) : "";
		if (saved && draft.thinking !== saved) {
			draft.thinking = saved;
			render();
		}
	}, [draft, snapshot.showThinking, thinkingDraftKey]);
	const changeThinking = useCallback((value: string) => {
		draft.thinking = value;
		writeTextDraft(thinkingDraftKey, value);
		render();
	}, [draft, thinkingDraftKey]);
	const canonicalReady = reconciliation === "ready";
	// Unknown availability during reconciliation is not revocation. Retain
	// only an already-admitted generation with the same live registration;
	// new generations still require confirmed authority and interaction readiness.
	const sameLease = !!lease.current && !!registration && leaseRegistration.current === registration && leaseKey.current === key;
	const mountRegistration = !readOnly && !reveal && ((canonicalReady && ready && available) || (sameLease && (!canonicalReady || available))) ? registration : undefined;
	useEffect(() => {
		setFailed(false);
		if (!mountRegistration || !editor.current) return;
		const container = editor.current.ownerDocument.createElement("div");
		editor.current.append(container);
		const generation = createQuestionEditorLease({
			props: { ...questionMountContext(snapshot, chatId, new AbortController().signal), answer: draft.answer, active: expanded && canonicalReady && ready && !reveal, onChange() {} },
			publish: answer => { const now = current.current; if (now.registration === registration && keyOf(now.snapshot) === key && now.available) draft.answer = answer; }, changed: render, failed: () => setFailed(true),
		});
		lease.current = generation;
		leaseRegistration.current = registration;
		leaseKey.current = key;
		try { Promise.resolve(mountRegistration.renderer.mountAnswerEditor(container, generation.props)).then(handle => generation.adopt(handle), () => generation.fail()); }
		catch { generation.fail(); }
		return () => { if (lease.current === generation) lease.current = null; generation.dispose(); container.remove(); };
	}, [key, chatId, mountRegistration]);
	useLayoutEffect(() => {
		if (lease.current && (leaseRegistration.current !== registration || leaseKey.current !== key || !mountRegistration)) { lease.current.dispose(); lease.current = null; }
		lease.current?.update(draft.answer, expanded && canonicalReady && ready && !reveal && !failed);
	});
	const widthLease = sameLease && mountRegistration && available && !failed && lease.current?.props.chatId === chatId ? lease.current : null;
	useEditorWidthPreference(widthLease, expanded && !reveal && canonicalReady && ready, widthPreference);

	const submit = useCallback(async () => {
		const before = current.current;
		const handle = lease.current;
		if (latch.current || before.reconciliation !== "ready" || !before.ready || !before.expanded || before.reveal || !before.available || !before.registration || leaseRegistration.current !== before.registration || leaseKey.current !== keyOf(before.snapshot) || before.failed || !handle?.ready || !isShownOnPage(root.current, controller)) return;
		latch.current = true; setSubmitting(true);
		try {
			const valid = () => {
				const now = current.current;
				return lease.current === handle && handle.ready && keyOf(now.snapshot) === keyOf(before.snapshot) && now.snapshot.questionId === before.snapshot.questionId && now.reconciliation === "ready" && now.ready && now.expanded && !now.reveal && now.available && !!now.registration && leaseRegistration.current === now.registration && leaseKey.current === keyOf(now.snapshot) && !now.failed && isShownOnPage(root.current, controller) && now.draft.answer.status === "ready";
			};
			const capture = (): Extract<ChatInput, { type: "plugin-question-answer" }> => {
				const now = current.current;
				if (!valid() || now.draft.answer.status !== "ready") throw new Error("Question is no longer ready");
				return { type: "plugin-question-answer", questionId: now.snapshot.questionId, occurrence: now.snapshot.occurrence, answer: now.draft.answer.value,
					...(now.snapshot.showThinking ? { thinking: now.draft.thinking } : {}),
					...(pluginQuestionNeedsReveal(now.snapshot) ? { readingThinking: now.draft.readingThinking } : {}),
				};
			};
			if (prepareSubmission) await prepareSubmission(capture, valid);
			else { await finishDictation(); if (valid()) await send(capture()); }
		} catch { /* Failed transcript delivery must never submit a stale answer. */ }
		finally { latch.current = false; setSubmitting(false); }
	}, [controller, send, prepareSubmission]);
	const latestSubmit = useRef(submit); latestSubmit.current = submit;
	useEnterSubmits(() => { void latestSubmit.current(); }, root);
	useEffect(() => ownPluginQuestionKeys({
		eligible: key => current.current.expanded && !current.current.reveal && current.current.reconciliation === "ready" && current.current.ready && isInteractionScopeEligible(root.current, controller)
			&& (key !== "Escape" || (current.current.available && !current.current.failed && !!current.current.registration && leaseRegistration.current === current.current.registration && leaseKey.current === keyOf(current.current.snapshot) && !!lease.current?.mounted && isInteractionScopeEligible(editor.current, controller))),
		contains: target => target instanceof Node && !!editor.current?.contains(target),
		key: key => current.current.registration && leaseRegistration.current === current.current.registration && leaseKey.current === keyOf(current.current.snapshot) ? lease.current?.key(key) ?? "pass" : "pass",
		submit: () => { void latestSubmit.current(); },
		cycle: key => {
			const active = document.activeElement;
			const hasReading = pluginQuestionNeedsReveal(current.current.snapshot);
			const chain = [
				...(hasReading && readingRef.current ? [{ contains: () => readingRef.current === active || !!readingRef.current?.contains(active), focus: () => readingRef.current?.focus() }] : []),
				...(current.current.registration && leaseRegistration.current === current.current.registration && leaseKey.current === keyOf(current.current.snapshot) && lease.current?.mounted ? [{ contains: () => !!editor.current?.contains(active), focus: () => lease.current?.focus() }] : []),
				...(current.current.snapshot.showThinking && thinking.current ? [{ contains: () => thinking.current === active || !!thinking.current?.contains(active), focus: () => thinking.current?.focus() }] : []),
			];
			if (!chain.length) return;
			// Escape leaves the focused editor on this event. A one-field
			// chain must blur instead of wrapping straight back into the editor.
			if (key === "Escape" && chain.length === 1) { if (active instanceof HTMLElement) active.blur(); return; }
			const index = chain.findIndex(field => field.contains()); chain[(index + 1) % chain.length]!.focus();
			const landed = document.activeElement;
			if (landed && landed !== document.body) flashFocus(landed, controller);
		},
	}), [controller, readingRef]);

	const speechLease = snapshot.showThinking ? null : lease.current;
	const append = useCallback(async (text: string) => {
		const now = current.current;
		if (now.dismissOnly || now.reveal || keyOf(now.snapshot) !== key) return; // Reading owns the unrevealed phase.
		// Host thinking is a draft channel, not plugin execution authority:
		// an already-captured final must survive reconciliation or compaction.
		if (snapshot.showThinking) changeThinking(joinDictation(draft.thinking, text));
		else if (!failed && speechLease === lease.current && now.registration && leaseRegistration.current === now.registration && now.available) await speechLease?.append(text);
	}, [key, snapshot.showThinking, speechLease, failed, draft, changeThinking]);
	usePluginQuestionDictationTarget(append, !dismissOnly && !reveal);
	const micAvailable = !dismissOnly && (reveal || snapshot.showThinking || (!!registration && leaseRegistration.current === registration && !!lease.current?.speech && available && !failed));
	useEffect(() => { onMicAvailable(micAvailable); return () => onMicAvailable(false); }, [micAvailable, onMicAvailable]);
	const unavailable = canonicalReady && (!available || !registration || failed);
	// GET masks answer availability when the saved kind is read-only. Report
	// the session's reason, not a question error, for a matching renderer.
	const showUnavailable = unavailable && (!readOnly || !registration || failed);
	const canSubmit = canonicalReady && ready && available && !!registration && leaseRegistration.current === registration && leaseKey.current === key && !failed && !!lease.current?.ready && draft.answer.status === "ready" && !submitting;
	const showThinking = snapshot.showThinking && !dismissOnly;
	return <div ref={root} data-testid="plugin-question-dock">
		{!expanded && <QuestionDockBar toolName="explain" question={snapshot.input.question} toolLabel={snapshot.label} variant={reveal ? "reveal" : "collapsed"} onExpand={() => { void finishDictation().then(onExpand, () => {}); }} />}
		<div className={expanded ? "dock-variant relative" : "invisible h-0 overflow-hidden"}>
			{onCollapse && (
				<button
					type="button"
					data-testid="plugin-question-dock-collapse"
					aria-label="Collapse question"
					title="Hide question"
					onClick={onCollapse}
					className="dock-hide absolute right-2.5 top-2 z-10 flex items-center gap-1 rounded-full border border-control-edge bg-control px-2.5 py-1 text-xs font-medium text-muted-foreground backdrop-blur transition-colors hover:bg-row-hover hover:text-foreground active:bg-row-pressed"
				>
					<ChevronDownIcon className="size-3.5" aria-hidden />
					<span>Hide</span>
				</button>
			)}
			<div data-plugin-mount="" className="space-y-3 px-4 py-3">
				<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{snapshot.input.type === "predict" ? "Prediction" : snapshot.label}</div>
				<PluginQuestionPresentation snapshot={snapshot} chatId={chatId} registration={mountRegistration} failed={() => { setFailed(true); lease.current?.dispose(); }} />
				{reconciliation === "syncing" && <LoadingIndicator size="compact" label="Preparing question…" />}
				{showUnavailable && <p role="status" className="text-sm text-muted-foreground">Question unavailable</p>}
				<div ref={editor} data-lh-flash-box="" className={unavailable || failed ? "hidden" : "min-w-0"} />
			</div>
			{/* Plugin DOM is intentionally outside the footer's native form. */}
			<form onSubmit={event => { event.preventDefault(); void submit(); }} className="border-t border-border/40 p-2">
				<div data-testid={showThinking ? "thinking-field" : undefined}
					data-lh-flash-box={showThinking ? "" : undefined}
					data-mobile-pill={showThinking ? "true" : undefined}
					data-recording={showThinking && dictation?.active ? "true" : undefined}
					className={showThinking ? dockFieldFrame : undefined}>
					{showThinking && <div className="sr-only">Your thinking</div>}
					{!dismissOnly && dictation && <MobileDictationError dictation={dictation} />}
					<DockFieldRow value={draft.thinking} recording={dictation?.active} plain={!showThinking}>
						{showThinking && dictation?.active && (
							<div className="flex min-w-0 flex-1 items-center">
								<InlineDictationIndicator dictation={dictation} testId="plugin-question-dictation-indicator" />
							</div>
						)}
						{showThinking && (
							<PathInput ref={thinking} value={draft.thinking} onValueChange={changeThinking} data-composer-editor="" data-mobile-placeholder="Your thinking…" onKeyDown={event => {
								if (composingQuestionKey(event) || pluginQuestionKeySuppressed(event)) return;
								if (!isInteractionScopeEligible(event.currentTarget, controller)) return;
								if (event.key === "Enter" && !event.altKey && (!event.shiftKey || event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit(); }
							}} className={cn(dockFieldInput, dictation?.active && "hidden")} placeholder="Your thinking" />
						)}
						<div data-composer-trailing="" className={showThinking ? dockFieldActions : "flex items-center justify-between gap-2 p-1"}>
							{expanded && !dismissOnly && <DockInputSettings />}
							{(unavailable || readOnly) && <Button type="button" variant="ghost" disabled={!ready || submitting} onClick={() => { if (latch.current || !current.current.ready) return; latch.current = true; void finishDictation().then(dismiss).catch(() => {}).finally(() => { latch.current = false; }); }}>Dismiss question</Button>}
							{!dismissOnly && dictation && (
								<MobileDictationButton
									dictation={dictation}
									disabled={dictationDisabled || !micAvailable || submitting}
									testId="plugin-question-dictation-toggle"
								/>
							)}
							{!dismissOnly && <Button type="submit" aria-label="Submit answer" title="↵ submits · ⇧↵ newline" disabled={!canSubmit} className={showThinking ? dockSubmitButton : cn("ml-auto h-9 shrink-0 rounded-md px-3.5 text-sm font-medium hover:bg-action", composerSendAccent)}>
								<span className={showThinking ? "sr-only" : undefined}>Submit answer</span>
								{showThinking && (
									<span className={cn("flex size-9 items-center justify-center rounded-full transition-colors", canSubmit ? composerSendAccent : "bg-secondary text-muted-foreground/70")}>
										<ArrowUpIcon className="size-[18px]" aria-hidden />
									</span>
								)}
							</Button>}
						</div>
					</DockFieldRow>
				</div>
			</form>
		</div>
	</div>;
}
