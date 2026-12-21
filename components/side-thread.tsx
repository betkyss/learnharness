"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpIcon, MessageCircleQuestion, SquareIcon, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { actionForBinding, isAntigravitySideContinuationUnavailable, collectCitations, eventBinding, SIDE_QUOTE_MAX_CHARS, SIDE_QUESTION_MAX_CHARS, type TextSelector, type TutorCitation } from "@/src/core";
import { InlineDictationIndicator, MobileDictationButton, MobileDictationError, type DictationPhase } from "./dictation";
import { CitationActionsContext } from "./citation-chip";
import { Message, MessageContent, MessageResponse } from "./ai-elements/message";
import { Shimmer } from "./ai-elements/shimmer";
import { BrailleSpinner } from "./braille-spinner";
import { Textarea } from "./ui/textarea";
import { HostDialog } from "./host-dialog";
import { FloatingPinButton, FloatingWindow, FloatingWindowHeader } from "./floating-window";
import type { FloatingFrame, FloatingViewport } from "./floating-window-geometry";
import { shouldCommitSheetDismiss } from "./mobile-session-sheet";
import { attachOrientationScrollGuard } from "./scroll-anchor";
import { isMobileSheetViewport } from "./use-narrow-viewport";
import { placeSideThread } from "./side-thread-float";
import { nativeSelectionAction, type SelectionAction } from "./selection-action-registry";
import type { SideThreadAnchor, SideThreadOpenArgs, SideThreadState } from "./use-side-thread";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { composerSendAccent, composerStopAccent, useMobileComposerLayout } from "./mobile-composer-layout";
import { shouldKeepSideThreadPinned } from "./chat-scroll-lockstep";
import { useRightPanelChrome } from "./right-panel";

/** Ask always opens the selected teaching segment's ONE conversation. Cite
 * is an independent action that inserts a chip into the main/thinking field. */
export function createSideQuestionActions({ open }: { open: (args: SideThreadOpenArgs) => void }): SelectionAction[] {
	return [nativeSelectionAction({
		id: "side-ask", name: "Ask", ariaLabel: "Ask a side question about this selection", icon: MessageCircleQuestion, visible: () => true,
		disabledLabel: (capture) => capture.selector.text.length > SIDE_QUOTE_MAX_CHARS ? "Shorten selection" : null,
		onSelect: (capture) => {
			const { text, start, end, prefix, suffix } = capture.selector;
			open({ anchor: { kind: "range", range: capture.range.cloneRange() }, passage: {
				text, sourceMessageId: capture.messageId, selector: { start, end, prefix, suffix },
			} });
			return true;
		},
	})];
}
function composerPassage(state: SideThreadState) {
	return state.pendingPassage === state.optimisticQuestion?.passage ? undefined : state.pendingPassage;
}
export function sideThreadPlaceholder(state: SideThreadState): string {
	return composerPassage(state) ? "Ask about this passage…" : (state.messages.length || state.optimisticQuestion) ? "Ask a follow-up…" : "Ask a side question…";
}
export interface SideThreadHandlers {
	dictation?: { phase: DictationPhase; active: boolean; blocked: boolean; error: string | null; levelRef?: { current: number }; toggle: () => void; finish: () => Promise<void>; clearError?: () => void };
	readDraft?: () => string;
	draft?: string;
	onDraftChange?: (text: string) => void;
	onAsk: (question: string, retry?: boolean) => Promise<boolean>;
	onStop: () => void;
	onExpand: () => void;
	onFloat: () => void;
	onClose: () => void;
	onCurrentStep?: () => void;
}
function Passage({ text, chatId, sourceMessageId, selector, citation: savedCitation }: { text: string; chatId?: string; sourceMessageId?: string; selector?: Omit<TextSelector, "text">; citation?: TutorCitation }) {
	const actions = useContext(CitationActionsContext);
	const quote = <blockquote className="line-clamp-3 border-l-2 border-border pl-2 text-xs italic text-muted-foreground">{text}</blockquote>;
	if (!actions?.openSource || (!savedCitation && (!chatId || !sourceMessageId))) return quote;
	const citation: TutorCitation = savedCitation ?? { version: 1, chatId: chatId!, messageId: sourceMessageId!, text,
		...(selector ?? { start: 0, end: text.length, prefix: "", suffix: "" }) };
	return <button type="button" data-testid="side-passage-link" aria-label="Show the quoted tutor text" title="Show in the lesson"
		className="cursor-pointer rounded-sm text-left hover:bg-row-hover" onClick={(event) => actions.openSource!(citation, event.currentTarget)}>{quote}</button>;
}

/** #451's companion body, rendering the durable raw messages supplied by
 * #487's service. There is no sharing toggle, generated note, or deletion. */
export function SideThreadBody({ state, chatId, draft, readDraft, dictation, onDraftChange, onAsk, onStop, onExpand, onFloat, onClose, onCurrentStep, onDragStart, mobileSheet = false, closeBtnRef, editorRef, editorReady = true, passageFocusReady = true }: {
	state: SideThreadState; chatId?: string; onDragStart?: (event: React.PointerEvent<HTMLElement>) => void; mobileSheet?: boolean; closeBtnRef?: React.RefObject<HTMLButtonElement | null>;
	editorRef?: React.RefObject<HTMLTextAreaElement | null>; editorReady?: boolean; passageFocusReady?: boolean;
} & SideThreadHandlers) {
	const controller = useOptionalInteractionLayers();
	const panelChrome = useRightPanelChrome();
	const [question, setQuestion] = useState(draft ?? "");
	const draftRef = useRef(question);
	const changeDraft = (text: string) => { draftRef.current = text; setQuestion(text); onDraftChange?.(text); };
	useLayoutEffect(() => {
		const saved = readDraft?.() ?? draft;
		if (saved !== undefined && saved !== draftRef.current) { draftRef.current = saved; setQuestion(saved); }
	}, [draft, readDraft, state]);
	const localInputRef = useRef<HTMLTextAreaElement>(null);
	const inputRef = editorRef ?? localInputRef;
	const dictationActive = Boolean(dictation?.active);
	const composerLayout = useMobileComposerLayout<HTMLDivElement>(question, mobileSheet && !dictationActive, { desktopStacked: !dictationActive });
	const composerRef = composerLayout.ref;
	const scrollRef = useRef<HTMLDivElement>(null);
	const followAnswer = useRef(true);
	const [dragY, setDragY] = useState(0);
	const [dragging, setDragging] = useState(false);
	const swipeRef = useRef<{
		startX: number;
		startY: number;
		lastX: number;
		lastY: number;
		startTime: number;
		locked: boolean;
	} | null>(null);

	const beginHeaderSwipe = useCallback((e: React.TouchEvent) => {
		swipeRef.current = null;
		if (e.touches.length !== 1) return;
		const touch = e.touches[0]!;
		swipeRef.current = {
			startX: touch.clientX,
			startY: touch.clientY,
			lastX: touch.clientX,
			lastY: touch.clientY,
			startTime: Date.now(),
			locked: false,
		};
	}, []);

	const moveHeaderSwipe = useCallback((e: React.TouchEvent) => {
		const swipe = swipeRef.current;
		if (!swipe || e.touches.length !== 1) return;
		const touch = e.touches[0]!;
		swipe.lastX = touch.clientX;
		swipe.lastY = touch.clientY;
		const dy = touch.clientY - swipe.startY;
		const dx = touch.clientX - swipe.startX;
		if (!swipe.locked) {
			if (dy < 8) {
				if (dy < -8 || Math.abs(dx) > 14) swipeRef.current = null;
				return;
			}
			if (Math.abs(dx) > dy * 0.9) {
				swipeRef.current = null;
				return;
			}
			swipe.locked = true;
			setDragging(true);
		}
		setDragY(Math.max(0, dy));
	}, []);

	const endHeaderSwipe = useCallback(() => {
		const swipe = swipeRef.current;
		swipeRef.current = null;
		if (!swipe) return;
		const finalY = Math.max(0, swipe.lastY - swipe.startY);
		const finalX = swipe.lastX - swipe.startX;
		setDragging(false);
		setDragY(0);
		if (
			swipe.locked &&
			shouldCommitSheetDismiss({
				dy: finalY,
				dx: finalX,
				durationMs: Date.now() - swipe.startTime,
				startedInHeader: true,
				scrollTopAtStart: 0,
			})
		) {
			onClose();
		}
	}, [onClose]);

	useEffect(() => {
		if (!state.restored && !mobileSheet && editorReady && isInteractionScopeEligible(inputRef.current, controller)) {
			inputRef.current?.focus({ preventScroll: true });
		}
	}, [state.mode, state.restored, controller, mobileSheet, editorReady, inputRef]);
	const focusedPassage = useRef<SideThreadState["pendingPassage"]>(undefined);
	useEffect(() => {
		// A docked Ask can arrive before a cramped desktop window expands.
		// Focus once when that passage becomes visible, not on later tab switches.
		const passage = state.pendingPassage;
		const input = inputRef.current;
		if (!passage) {
			focusedPassage.current = undefined;
		} else if (passage !== focusedPassage.current && passageFocusReady && editorReady && input && isInteractionScopeEligible(input, controller)) {
			input.focus({ preventScroll: true });
			focusedPassage.current = passage;
		}
	}, [state.pendingPassage, passageFocusReady, editorReady, inputRef, controller]);
	useLayoutEffect(() => {
		const scroll = scrollRef.current;
		if (!scroll) return;
		// A single long question can move the reply a screen away in one commit.
		// On phones, use the reader's position from before the content grew.
		const follow = (mobileSheet || isMobileSheetViewport(window)) ? followAnswer.current : scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 160;
		if (follow || (state.sending && state.optimisticQuestion && followAnswer.current)) scroll.scrollTop = scroll.scrollHeight;
	}, [state.messages, state.optimisticQuestion, state.sending, state.streamText, state.answering, mobileSheet]);
	useEffect(() => {
		const scroll = scrollRef.current;
		if (!scroll) return;
		const guard = attachOrientationScrollGuard(scroll, {
			itemSelector: "[data-side-message-id]",
			itemIdAttr: "data-side-message-id",
			isAtBottom: () => followAnswer.current || scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 16,
			scrollToBottomInstant: () => {
				scroll.scrollTop = scroll.scrollHeight;
			},
		});
		let prevW = scroll.clientWidth;
		let prevH = scroll.clientHeight;
		let observer: ResizeObserver | undefined;
		if (typeof ResizeObserver !== "undefined") {
			observer = new ResizeObserver(() => {
				const nextW = scroll.clientWidth;
				const nextH = scroll.clientHeight;
				const widthChanged = Math.abs(nextW - prevW) > 12;
				const heightChanged = Math.abs(nextH - prevH) >= 0.5;
				// Composer growth/shrink or keyboard open/close (height-only resize) keeps
				// at-bottom pinned on BOTH desktop and mobile; width changes are handled by guard.
				if (
					!widthChanged &&
					heightChanged &&
					scroll.dataset.orientationRestoring !== "true" &&
					shouldKeepSideThreadPinned({
						followAnswer: followAnswer.current,
						prevClientHeight: prevH,
						scrollHeight: scroll.scrollHeight,
						scrollTop: scroll.scrollTop,
					})
				) {
					scroll.scrollTop = scroll.scrollHeight;
					followAnswer.current = true;
				}
				prevW = nextW;
				prevH = nextH;
			});
			observer.observe(scroll);
		}
		return () => {
			guard.dispose();
			observer?.disconnect();
		};
	}, [mobileSheet]);
	const submitting = useRef(false);
	const submit = async (retry = false) => {
		const scope = composerRef.current ?? inputRef.current;
		if (submitting.current || state.sending || state.answering || !isInteractionScopeEligible(scope, controller)) return;
		submitting.current = true;
		try {
			if (!retry && dictation?.active) {
				try { await dictation.finish(); }
				catch { return; } // Keep the draft and inline dictation error.
			}
			if (!scope?.isConnected || !isInteractionScopeEligible(scope, controller)) return;
			// A dictation flush updates the saved draft synchronously, before
			// React commits its new prop. Never submit the pre-flush local text.
			const sent = retry ? "" : readDraft?.() ?? draftRef.current;
			if (!retry && !sent.trim()) return;
			followAnswer.current = true;
			await onAsk(sent, retry || undefined);
		} finally { submitting.current = false; }
	};
	const optimistic = state.optimisticQuestion;
	// On a transport retry the same request may already be in durable history.
	const messages = optimistic && !state.messages.some((message) => message.id === optimistic.message.id)
		? [...state.messages, optimistic.message] : state.messages;
	const pendingPassage = composerPassage(state);
	const last = messages.at(-1);
	const canSend = Boolean(question.trim() || dictationActive);
	return (
		<div
			className={cn(
				"flex min-h-0 flex-1 flex-col",
				mobileSheet ? "h-full w-full bg-background text-foreground" : "gap-3",
			)}
			data-testid="side-thread"
			style={mobileSheet && (dragY > 0 || dragging) ? {
				transform: `translateY(${dragY}px)`,
				transition: dragging ? "none" : "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
			} : undefined}
			onKeyDown={(event) => {
				if (!isInteractionScopeEligible(event.currentTarget, controller)) return;
				if (dictation && actionForBinding(eventBinding(event.nativeEvent)) === "toggle-dictation") {
					event.preventDefault(); event.stopPropagation(); dictation.toggle();
				} else if (event.key === "Enter") {
					// This companion owns its controls even when docked. Preserve
					// native button activation, but never submit the main question.
					event.stopPropagation();
				}
			}}
		>
			{mobileSheet ? (
				<header
					data-testid="side-thread-header"
					className="lh-mobile-fs-header shrink-0 border-b border-divider bg-background"
					onTouchStart={beginHeaderSwipe}
					onTouchMove={moveHeaderSwipe}
					onTouchEnd={endHeaderSwipe}
					onTouchCancel={endHeaderSwipe}
				>
					<div className="flex justify-center pt-1.5" aria-hidden="true">
						<span data-testid="side-thread-sheet-grabber" className="h-1 w-9 rounded-full bg-muted-foreground/30" />
					</div>
					<div className="flex h-[50px] items-center justify-between gap-3 px-4">
						<button
							ref={closeBtnRef}
							type="button"
							aria-label="Close side conversation"
							data-testid="side-thread-sheet-close"
							onClick={onClose}
							className="flex size-10 shrink-0 items-center justify-center rounded-full border border-control-edge bg-control text-foreground transition-colors active:bg-row-pressed"
						>
							<X aria-hidden="true" className="size-4" />
						</button>
						<h2 className="min-w-0 truncate text-base font-semibold tracking-tight">Side question</h2>
						<span className="size-10 shrink-0" aria-hidden="true" />
					</div>
				</header>
			) : !panelChrome && (
				<FloatingWindowHeader title="Side question" testId="side-thread-header" startDrag={onDragStart}
					icon={<MessageCircleQuestion aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />}
					actions={<FloatingPinButton unpin={state.mode === "panel"} label={state.mode === "popover" ? "Dock side conversation" : "Float side conversation"}
						title={state.mode === "popover" ? "Pin to side" : "Unpin to float"} onClick={state.mode === "popover" ? onExpand : onFloat} />}
					close={onClose} closeLabel="Close side conversation" />
			)}
			<div
				ref={scrollRef}
				data-side-scroll=""
				className={cn(
					"flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto",
					mobileSheet && "overscroll-contain px-4 py-3",
				)}
				onScroll={event => {
					const scroll = event.currentTarget;
					if (scroll.dataset.orientationRestoring === "true") return;
					followAnswer.current = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 4;
				}}
			>
				{messages.map((message) => (
					message.role === "user" ? (
						<div
							key={message.id}
							data-testid="side-learner-message"
							data-side-message-id={message.id}
							className="my-2 w-full border-l-[calc(3ch-14px)] border-muted-foreground/30 bg-card py-1 pl-[14px] pr-4 font-ui text-xs [overflow-wrap:anywhere]"
						>
							<div className="font-medium uppercase tracking-wide text-muted-foreground">You</div>
							{message.quotes?.length ? (
								<div className="my-1.5 flex flex-col gap-1.5">
									{message.quotes.map((quote, index) => (
										<Passage key={index} text={quote} citation={collectCitations(message.quoteCitations?.[index] ?? "")[0]?.citation} />
									))}
								</div>
							) : null}
							<div className="lh-prose whitespace-pre-wrap text-foreground">{message.text}</div>
						</div>
					) : (
						<Message key={message.id} from="assistant" className="max-w-full" data-testid="side-helper-message" data-side-message-id={message.id}>
							<MessageContent className="w-full min-w-0">
								<MessageResponse>{message.text}</MessageResponse>
								{message.stopped && <span className="font-ui text-xs text-muted-foreground">Stopped</span>}
								{message.error && <span role="alert" className="text-xs text-destructive">{isAntigravitySideContinuationUnavailable(message.error) ? "This answer could not be linked to a reusable Antigravity session." : message.error}</span>}
							</MessageContent>
						</Message>
					)
				))}
				{state.answering && (
					<div data-testid="side-streaming-answer">
						{state.streamText ? (
							<Message from="assistant" className="max-w-full">
								<MessageContent className="w-full min-w-0">
									<MessageResponse streaming>{state.streamText}</MessageResponse>
								</MessageContent>
							</Message>
						) : (
							<span className="flex items-center gap-2 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
								<BrailleSpinner label="Thinking" />
								<Shimmer duration={1}>THINKING…</Shimmer>
							</span>
						)}
					</div>
				)}
				{state.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}
				{!state.sending && !state.answering && !optimistic && (last?.role === "user" || (last?.role === "assistant" && last.error !== undefined)) && (
					<button type="button" className="self-start font-ui text-xs text-muted-foreground hover:text-foreground" onClick={() => void submit(true)}>Retry answer</button>
				)}
			</div>
			<div className={cn("flex shrink-0 flex-col gap-1.5", mobileSheet && "lh-mobile-sheet-footer border-t border-divider/60 bg-background px-3 pt-2")}>
				{onCurrentStep && <button type="button" data-testid="side-current-step" className="flex items-center gap-1.5 self-start font-ui text-xs text-muted-foreground hover:text-foreground" onClick={onCurrentStep}>
					Go to current step <ArrowRight aria-hidden="true" className="size-3.5" />
				</button>}
				{pendingPassage && <Passage text={pendingPassage.text} chatId={chatId} sourceMessageId={pendingPassage.sourceMessageId} selector={pendingPassage.selector} />}
				{dictation && <MobileDictationError dictation={dictation} />}
				<div
					{...composerLayout}
					data-testid="side-composer-surface"
					data-recording={dictationActive ? "true" : undefined}
					className="flex min-h-12 items-end gap-0.5 rounded-[24px] border bg-composer p-0.5 focus-within:border-ring/50"
				>
					{dictationActive && dictation && (
						<div className="flex min-w-0 flex-1 items-center">
							<InlineDictationIndicator dictation={dictation} testId="side-dictation-indicator" />
						</div>
					)}
					<Textarea
						ref={inputRef}
						aria-label="Side question"
						data-testid="side-thread-input"
						data-composer-editor=""
						className={cn(
							"field-sizing-content lh-input max-h-36 min-h-11 flex-1 resize-none border-0 bg-transparent px-3 py-2.5 leading-6 shadow-none focus-visible:ring-0 dark:bg-transparent",
							dictationActive && "hidden",
						)}
						rows={1}
						value={question}
						maxLength={SIDE_QUESTION_MAX_CHARS}
						placeholder={sideThreadPlaceholder(state)}
						onChange={(event) => changeDraft(event.target.value)}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing || !isInteractionScopeEligible(inputRef.current, controller)) return;
							if (event.key === "Enter" && (!event.shiftKey || event.metaKey || event.ctrlKey)) { event.preventDefault(); event.stopPropagation(); void submit(); }
							else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
						}}
					/>
					<div data-composer-trailing="" className="flex shrink-0 items-end gap-0.5">
						{dictation && (
							<MobileDictationButton
								dictation={dictation}
								onToggle={() => { if (isInteractionScopeEligible(composerRef.current, controller)) dictation.toggle(); }}
								testId="side-dictation-toggle"
								startLabel="Start side dictation"
								stopLabel="Stop side dictation"
							/>
						)}
						<button
							type="button"
							aria-label={state.answering ? "Stop side answer" : "Send side question"}
							onPointerDown={event => {
								if (event.pointerType === "touch" && (mobileSheet || isMobileSheetViewport(window)) && document.activeElement === inputRef.current) event.preventDefault();
							}}
							disabled={state.sending || (!state.answering && !canSend)}
							onClick={state.answering ? onStop : () => void submit()}
							className="flex size-11 shrink-0 items-center justify-center rounded-full bg-transparent transition-colors"
						>
							<span
								className={cn(
									"flex size-9 items-center justify-center rounded-full transition-colors",
									state.answering
										? composerStopAccent
										: canSend
											? composerSendAccent
											: "bg-secondary text-muted-foreground/70",
								)}
							>
								{state.answering ? <SquareIcon aria-hidden="true" className="size-3.5" /> : <ArrowUpIcon aria-hidden="true" className="size-4" />}
							</span>
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}

/** Fullscreen mobile sheet for Side question (portrait & landscape phones),
 *  matching MobileSessionSheetBody geometry, HostDialog isolation, and iOS keyboard alignment. */
export function SideThreadSheet({ state, chatId, ...handlers }: { state: SideThreadState; chatId: string } & SideThreadHandlers) {
	const closeBtnRef = useRef<HTMLButtonElement>(null);
	const editorRef = useRef<HTMLTextAreaElement>(null);
	const handleClose = useCallback(() => {
		handlers.onClose();
		return "closed" as const;
	}, [handlers.onClose]);
	return (
		<HostDialog
			open={true}
			onClose={handleClose}
			initialFocusRef={state.pendingPassage && !handlers.dictation?.active ? editorRef : closeBtnRef}
			aria-label="Side question"
			backdropProps={{
				className: "fixed inset-0 z-50 bg-background",
				"data-testid": "side-thread-sheet-backdrop",
			}}
			frame={<div className="h-full w-full overflow-hidden bg-background" />}
		>
			<SideThreadBody key={state.threadId} state={state} chatId={chatId} {...handlers} mobileSheet closeBtnRef={closeBtnRef} editorRef={editorRef} />
		</HostDialog>
	);
}

function anchorPlacement(anchor: SideThreadAnchor, composer: () => HTMLElement | null, dockAnchor?: () => HTMLElement | null): Pick<Parameters<typeof placeSideThread>[0], "kind" | "rect"> {
	if (anchor.kind === "range") {
		const lines = Array.from(anchor.range.getClientRects()).filter((rect) => rect.width || rect.height);
		if (lines.length) return { kind: "rect", rect: lines.at(-1)! };
	}
	const input = anchor.kind === "element" ? null : composer();
	const element = anchor.kind === "element" ? anchor.element : input?.closest('[data-testid="composer"]')?.parentElement ?? input;
	const kind = anchor.kind === "composer" ? "composer" : "rect";
	if (element?.isConnected) return { kind, rect: element.getBoundingClientRect() };
	const dock = kind === "composer" ? dockAnchor?.() : null;
	if (dock?.isConnected) return { kind: "dock", rect: dock.getBoundingClientRect() };
	return { kind, rect: new DOMRect(Math.max(8, window.innerWidth - 440), 80, 400, 0) };
}

/** Retains #451's anchored placement and draggable header; all eight
 * borders/corners resize the floating window without changing the dock.
 * Render as native session content, not a body portal: whole-session surfaces
 * must cover/inactivate this companion without closing it or losing its draft. */
export function SideThreadPopover({ state, chatId, composer, dockAnchor, onInitialFrame, onFrameCommit, ...handlers }: {
	state: SideThreadState; chatId: string; composer: () => HTMLElement | null; dockAnchor?: () => HTMLElement | null;
	onInitialFrame?: (frame: FloatingFrame) => void; onFrameCommit?: (frame: FloatingFrame) => void;
} & SideThreadHandlers) {
	const [editorReady, setEditorReady] = useState(false);
	const boxRef = useRef<HTMLDivElement>(null);
	const anchor = state.anchor;
	const observeAnchor = useCallback((box: HTMLElement) => ({
		// The main column moves when a right tab opens/resizes; the dock can reflow on its own.
		area: box.parentElement?.firstElementChild,
		dock: anchor.kind === "composer" ? dockAnchor?.() : null,
	}), [anchor.kind, dockAnchor]);
	const place = useCallback((box: HTMLElement, viewport: FloatingViewport) => {
		const content = box.firstElementChild as HTMLElement | null;
		const scroller = box.querySelector<HTMLElement>("[data-side-scroll]");
		const natural = (content?.scrollHeight ?? 0) + (scroller ? scroller.scrollHeight - scroller.clientHeight : 0);
		return placeSideThread({ ...anchorPlacement(anchor, composer, dockAnchor), viewport, contentHeight: natural + 26 });
	}, [anchor, composer, dockAnchor]);
	return <FloatingWindow boxRef={boxRef} title="Side question" testId="side-thread-popover" resizeTestPrefix="side-thread-resize"
		zIndex={60} place={place} observeAnchor={observeAnchor} initialFrame={state.initialFrame} onFrameCommit={onFrameCommit}
		onPlaced={() => {
			setEditorReady(true);
			const box = boxRef.current;
			if (!box || state.restored) return;
			if (onInitialFrame) {
				const { left: x, top: y, width, height } = box.getBoundingClientRect();
				if (width > 0 && height > 0) onInitialFrame({ x, y, width, height });
			}
		}}>
		{startDrag => <SideThreadBody key={state.threadId} state={state} chatId={chatId} {...handlers} onDragStart={startDrag} editorReady={editorReady} />}
	</FloatingWindow>;
}
export function SideThreadPanel({ children }: { children: ReactNode }) {
	return <aside aria-label="Side question" data-testid="side-thread-panel" className="flex min-h-0 min-w-0 flex-1 flex-col p-3">{children}</aside>;
}
