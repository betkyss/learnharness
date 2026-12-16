"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpIcon, GripVertical, MessageCircleQuestion, Pin, PinOff, SquareIcon, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { actionForBinding, isAntigravitySideContinuationUnavailable, collectCitations, eventBinding, SIDE_QUOTE_MAX_CHARS, SIDE_QUESTION_MAX_CHARS, type TextSelector, type TutorCitation } from "@/src/core";
import { InlineDictationIndicator, MobileDictationButton, MobileDictationError, type DictationPhase } from "./dictation";
import { CitationActionsContext } from "./citation-chip";
import { Message, MessageContent, MessageResponse } from "./ai-elements/message";
import { Shimmer } from "./ai-elements/shimmer";
import { BrailleSpinner } from "./braille-spinner";
import { Button } from "./ui/button";
import { HostCloseButton } from "./host-close-button";
import { Textarea } from "./ui/textarea";
import { HostDialog } from "./host-dialog";
import { shouldCommitSheetDismiss } from "./mobile-session-sheet";
import { attachOrientationScrollGuard } from "./scroll-anchor";
import { isMobileSheetViewport } from "./use-narrow-viewport";
import { preferDockPlacement, fitResizableSideThreadFrame, placeSideThread, readSavedSideThreadFrame, resizeSideThread, writeSavedSideThreadFrame, type SideThreadFrame, type SideThreadFrameSnapshot, type SideThreadResizeEdge, type SideThreadPlacement, type SideThreadViewport } from "./side-thread-float";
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
export function sideThreadPlaceholder(state: SideThreadState): string {
	return state.pendingPassage ? "Ask about this passage…" : state.messages.length ? "Ask a follow-up…" : "Ask a side question…";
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
	const [question, setQuestion] = useState(draft || state.failedQuestion || "");
	const draftRef = useRef(question);
	const draftWriter = useRef(onDraftChange); draftWriter.current = onDraftChange;
	const changeDraft = (text: string) => { draftRef.current = text; setQuestion(text); draftWriter.current?.(text); };
	useEffect(() => {
		if (state.failedQuestion && !draftRef.current.trim()) {
			draftRef.current = state.failedQuestion; setQuestion(state.failedQuestion); draftWriter.current?.(state.failedQuestion);
		}
	}, [state.failedQuestion]);
	useLayoutEffect(() => {
		if (draft !== undefined && draft !== draftRef.current) { draftRef.current = draft; setQuestion(draft); }
	}, [draft]);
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
		if (follow) scroll.scrollTop = scroll.scrollHeight;
	}, [state.messages, state.streamText, state.answering, mobileSheet]);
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
	const submit = async () => {
		const scope = composerRef.current ?? inputRef.current;
		if (state.answering || !isInteractionScopeEligible(scope, controller)) return;
		if (dictation?.active) {
			try { await dictation.finish(); }
			catch { return; } // Keep the draft and inline dictation error.
		}
		if (!isInteractionScopeEligible(scope, controller)) return;
		// A dictation flush updates the saved draft synchronously, before
		// React commits its new prop. Never submit the pre-flush local text.
		const sent = readDraft?.() ?? draftRef.current;
		if (!sent.trim()) return;
		followAnswer.current = true;
		if (await onAsk(sent) && (readDraft?.() ?? draftRef.current) === sent) changeDraft("");
	};
	const last = state.messages.at(-1);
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
				<div className={`flex items-center gap-1.5 ${onDragStart ? "cursor-grab touch-none select-none active:cursor-grabbing" : ""}`}
					data-testid="side-thread-header" onPointerDown={onDragStart}>
					{onDragStart && <GripVertical aria-hidden="true" className="-ml-1 size-3.5 text-muted-foreground" />}
					<MessageCircleQuestion aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
					<span className="min-w-0 flex-1 truncate font-ui text-xs text-muted-foreground">Side question</span>
					<Button type="button" size="icon-xs" variant="ghost" aria-label={state.mode === "popover" ? "Dock side conversation" : "Float side conversation"}
						title={state.mode === "popover" ? "Pin to side" : "Unpin to float"} onClick={state.mode === "popover" ? onExpand : onFloat}>
						{state.mode === "popover" ? <Pin aria-hidden="true" /> : <PinOff aria-hidden="true" />}
					</Button>
					<HostCloseButton aria-label="Close side conversation" title="Close" onClick={onClose} />
				</div>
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
				{state.messages.map((message) => (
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
				{!state.answering && (last?.role === "user" || (last?.role === "assistant" && last.error !== undefined)) && (
					<button type="button" className="self-start font-ui text-xs text-muted-foreground hover:text-foreground" onClick={() => void onAsk("", true)}>Retry answer</button>
				)}
			</div>
			<div className={cn("flex shrink-0 flex-col gap-1.5", mobileSheet && "lh-mobile-sheet-footer border-t border-divider/60 bg-background px-3 pt-2")}>
				{onCurrentStep && <button type="button" data-testid="side-current-step" className="flex items-center gap-1.5 self-start font-ui text-xs text-muted-foreground hover:text-foreground" onClick={onCurrentStep}>
					Go to current step <ArrowRight aria-hidden="true" className="size-3.5" />
				</button>}
				{state.pendingPassage && <Passage text={state.pendingPassage.text} chatId={chatId} sourceMessageId={state.pendingPassage.sourceMessageId} selector={state.pendingPassage.selector} />}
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
							disabled={!state.answering && !canSend}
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

function sideThreadViewport(): SideThreadViewport {
	const viewport: SideThreadViewport = { width: window.innerWidth, height: window.innerHeight };
	const root = document.documentElement;
	if (root.classList.contains("lh-electron") && root.dataset.lhPlatform === "darwin") {
		const css = getComputedStyle(root);
		const zoom = Number.parseFloat(css.getPropertyValue("--lh-zoom")) || 1;
		const width = Number.parseFloat(css.getPropertyValue("--lh-traffic-lights-width")) / zoom;
		const height = Number.parseFloat(css.getPropertyValue("--lh-traffic-lights-height")) / zoom;
		if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) viewport.trafficLights = { width, height };
	}
	return viewport;
}

const RESIZE_HANDLES: { edge: SideThreadResizeEdge; className: string }[] = [
	{ edge: "n", className: "inset-x-3 top-0 h-2 cursor-ns-resize" },
	{ edge: "s", className: "inset-x-3 bottom-0 h-2 cursor-ns-resize" },
	{ edge: "w", className: "inset-y-3 left-0 w-2 cursor-ew-resize" },
	{ edge: "e", className: "inset-y-3 right-0 w-2 cursor-ew-resize" },
	{ edge: "nw", className: "left-0 top-0 size-3 cursor-nwse-resize" },
	{ edge: "ne", className: "right-0 top-0 size-3 cursor-nesw-resize" },
	{ edge: "sw", className: "bottom-0 left-0 size-3 cursor-nesw-resize" },
	{ edge: "se", className: "bottom-0 right-0 size-3 cursor-nwse-resize" },
];

/** Retains #451's anchored placement and draggable header; all eight
 * borders/corners resize the floating window without changing the dock.
 * Render as native session content, not a body portal: whole-session surfaces
 * must cover/inactivate this companion without closing it or losing its draft. */
export function SideThreadPopover({ state, chatId, composer, dockAnchor, ...handlers }: {
	state: SideThreadState; chatId: string; composer: () => HTMLElement | null; dockAnchor?: () => HTMLElement | null;
} & SideThreadHandlers) {
	const boxRef = useRef<HTMLDivElement>(null);
	const [placement, setPlacement] = useState<SideThreadPlacement | null>(null);
	const [frame, setFrame] = useState<SideThreadFrame | null>(null);
	// Keep the preference separate from the fitted frame: a temporary small
	// window or zoom change must not permanently move or shrink the panel.
	const preferredFrame = useRef<SideThreadFrame | null>(null);
	const dirtyFrame = useRef(false);
	const profile = useRef<string | null>(null);
	const finishGesture = useRef<(() => void) | null>(null);
	const reposition = useRef<(() => void) | null>(null);
	useLayoutEffect(() => { reposition.current?.(); });
	const movedInDock = useRef(false);
	const flushSavedFrame = useCallback(() => {
		if (!dirtyFrame.current || !preferredFrame.current) return;
		dirtyFrame.current = false;
		const bridge = window.lh?.sideThreadFrames;
		if (profile.current && bridge) bridge.save(profile.current, preferredFrame.current);
		else writeSavedSideThreadFrame(preferredFrame.current);
	}, []);
	useEffect(() => {
		window.addEventListener("pagehide", flushSavedFrame);
		window.addEventListener("beforeunload", flushSavedFrame);
		return () => {
			window.removeEventListener("pagehide", flushSavedFrame);
			window.removeEventListener("beforeunload", flushSavedFrame);
			flushSavedFrame();
		};
	}, [flushSavedFrame]);
	useLayoutEffect(() => {
		let raf = 0;
		const bridge = window.lh?.sideThreadFrames;
		let ready = false;
		let active = true;
		const place = () => {
			const box = boxRef.current;
			if (!box || !ready) return;
			const viewport = sideThreadViewport();
			const anchor = anchorPlacement(state.anchor, composer, dockAnchor);
			if (anchor.kind !== "dock") movedInDock.current = false;
			if (preferredFrame.current && (movedInDock.current || !preferDockPlacement(anchor, preferredFrame.current, viewport))) {
				const next = fitResizableSideThreadFrame(preferredFrame.current, viewport);
				setFrame(current => current && next.x === current.x && next.y === current.y && next.width === current.width && next.height === current.height ? current : next);
				return;
			}
			const content = box.firstElementChild as HTMLElement | null;
			const scroller = box.querySelector<HTMLElement>("[data-side-scroll]");
			const natural = (content?.scrollHeight ?? 0) + (scroller ? scroller.scrollHeight - scroller.clientHeight : 0);
			setFrame(null);
			const next = placeSideThread({ ...anchor, viewport, contentHeight: natural + 26 });
			const { left, width, top, bottom } = next.style;
			setPlacement(previous => previous?.maxHeight === next.maxHeight && previous.style.left === left && previous.style.width === width
				&& previous.style.top === top && previous.style.bottom === bottom ? previous : next);
		};
		const rePlace = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(place); };
		const apply = (snapshot: SideThreadFrameSnapshot | null, fallback: SideThreadFrame | null = null) => {
			if (ready && snapshot?.profile === profile.current) return;
			// Complete a gesture against its old profile before restoring the new one.
			finishGesture.current?.();
			movedInDock.current = false;
			profile.current = snapshot?.profile ?? null;
			preferredFrame.current = snapshot?.frame ?? fallback;
			ready = true;
			place();
		};
		reposition.current = place;
		const legacy = readSavedSideThreadFrame();
		const unsubscribe = bridge?.onProfile(apply);
		if (bridge) {
			void bridge.get(legacy).then(
				snapshot => { if (active && !ready) apply(snapshot, snapshot ? null : legacy); },
				() => { if (active && !ready) apply(null, legacy); },
			);
		} else apply(null, legacy);
		const observer = new MutationObserver(rePlace);
		if (boxRef.current) observer.observe(boxRef.current, { childList: true, subtree: true, characterData: true });
		const chromeObserver = new MutationObserver(rePlace);
		chromeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-lh-platform"] });
		// The transcript can reflow when a right tab opens/resizes without
		// a window resize. Track the stable main-pane shell, not a row.
		const main = boxRef.current?.closest("[data-page-main-body]");
		const mainObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(rePlace);
		if (main) mainObserver?.observe(main);
		const dock = state.anchor.kind === "composer" ? dockAnchor?.() : null;
		if (dock) {
			mainObserver?.observe(dock, { box: "border-box" });
			observer.observe(dock, { childList: true });
		}
		window.addEventListener("scroll", rePlace, true); window.addEventListener("resize", rePlace);
		return () => {
			active = false;
			reposition.current = null;
			unsubscribe?.();
			finishGesture.current?.();
			cancelAnimationFrame(raf);
			observer.disconnect(); chromeObserver.disconnect(); mainObserver?.disconnect();
			window.removeEventListener("scroll", rePlace, true); window.removeEventListener("resize", rePlace);
		};
	}, [composer, dockAnchor, state.anchor]);
	const placed = placement !== null || frame !== null;
	const track = (event: React.PointerEvent<HTMLElement>, nextFrame: (event: PointerEvent) => SideThreadFrame) => {
		finishGesture.current?.();
		const handle = event.currentTarget;
		const id = event.pointerId;
		try { handle.setPointerCapture(id); } catch { /* Synthetic / touch pointers without capture still track on window. */ }
		const move = (event: PointerEvent) => {
			if (event.pointerId !== id) return;
			const next = nextFrame(event);
			movedInDock.current = true;
			preferredFrame.current = next;
			dirtyFrame.current = true;
			setFrame(next);
		};
		const end = (event: PointerEvent) => {
			if (event.pointerId === id) finish();
		};
		const finish = () => {
			finishGesture.current = null;
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", end);
			handle.removeEventListener("pointercancel", end);
			handle.removeEventListener("lostpointercapture", end);
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", end);
			window.removeEventListener("pointercancel", end);
			flushSavedFrame();
		};
		finishGesture.current = finish;
		handle.addEventListener("pointermove", move);
		handle.addEventListener("pointerup", end);
		handle.addEventListener("pointercancel", end);
		handle.addEventListener("lostpointercapture", end);
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", end);
		window.addEventListener("pointercancel", end);
	};
	const currentFrame = (): SideThreadFrame => { const rect = boxRef.current!.getBoundingClientRect(); return { x: rect.left, y: rect.top, width: rect.width, height: rect.height }; };
	const startDrag = (event: React.PointerEvent<HTMLElement>) => {
		if (event.button !== 0 || (event.target as Element).closest("button") || !boxRef.current) return;
		event.preventDefault(); const start = currentFrame();
		const dx = event.clientX - start.x; const dy = event.clientY - start.y;
		track(event, (move) => fitResizableSideThreadFrame({ ...start, x: move.clientX - dx, y: move.clientY - dy }, sideThreadViewport()));
	};
	const startResize = (event: React.PointerEvent<HTMLElement>, edge: SideThreadResizeEdge) => {
		if (event.button !== 0 || !boxRef.current) return;
		event.preventDefault(); const start = currentFrame(); const origin = { x: event.clientX, y: event.clientY };
		track(event, (move) => resizeSideThread(start, edge, { x: move.clientX - origin.x, y: move.clientY - origin.y }, sideThreadViewport()));
	};
	const style: React.CSSProperties = frame ? { left: frame.x, top: frame.y, width: frame.width, height: frame.height }
		: placement ? { ...placement.style, maxHeight: placement.maxHeight } : { left: 0, top: 0, visibility: "hidden" };
	return <div ref={boxRef} role="dialog" aria-label="Side question" data-testid="side-thread-popover"
		style={{ position: "fixed", zIndex: 60, ...style }} className="lh-no-drag flex flex-col overflow-hidden rounded-xl border lh-menu-surface p-3 text-sm shadow-xl">
		<SideThreadBody key={state.threadId} state={state} chatId={chatId} {...handlers} onDragStart={startDrag} editorReady={placed} />
		{RESIZE_HANDLES.map(({ edge, className }) => <div key={edge} aria-hidden="true" data-side-resize={edge}
			data-testid={edge === "s" ? "side-thread-resize" : `side-thread-resize-${edge}`} className={`absolute touch-none ${className}`}
			onPointerDown={(event) => startResize(event, edge)} />)}
	</div>;
}
export function SideThreadPanel({ children }: { children: ReactNode }) {
	return <aside aria-label="Side question" data-testid="side-thread-panel" className="flex min-h-0 min-w-0 flex-1 flex-col p-3">{children}</aside>;
}
