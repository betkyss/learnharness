"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Hint } from "./ui/hint";
import { LoadingIndicator } from "./braille-spinner";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, ChevronUpIcon, SparklesIcon, XIcon } from "lucide-react";
import {
	CLAUDE_CODE_PROVIDER,
	resolveModelSpeed,
	sessionCacheHitRate,
	subscriptionLabel,
	subscriptionLabels,
	supportedModelSpeeds,
	type cliContextWindowOf,
	type SessionPricing,
	type TurnUsage,
} from "@/src/core";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInputShortcutScopeEligible } from "./plugin-input-focus";
import { DockSettingsContext } from "./dock-input-controls";
import { SessionModelMenu, type SessionMenuProps } from "./session-model-menu";
import { cycleModelPickerFocus, useMenuSaveFocus, walkMenuButtons } from "./menu-keyboard";
import { ModelMenuList, type ModelMenuProps } from "./settings/model-menu";
import { useNarrowViewport } from "./use-narrow-viewport";
import { HostDialog } from "@/components/host-dialog";
import { catalogLimits, useSessionModelState, type DraftModelSelection } from "@/components/model-picker";
import { contextLimitForModel, formatContextMeasurement } from "@/components/stats-bar";
import { formatUsd, planCostLabel, prettyModel } from "@/components/usage-format";
import { THINKING_LABEL } from "@/components/thinking-default";
import { SPEED_LABEL } from "@/components/settings/speed-menu";

export { formatProviderName } from "./model-catalog";

export interface MobileSessionSheetBodyProps extends SessionMenuProps {
	title?: string;
	turns: readonly TurnUsage[];
	contextTokens: number | null;
	cliContextWindow: ReturnType<typeof cliContextWindowOf>;
	pricing?: SessionPricing;
	onOpenDetail?: () => void;
	onClose: () => void;
	closeBtnRef?: React.RefObject<HTMLButtonElement | null>;
}

function SessionStatsCard({
	models, effectiveId, effectiveProvider, turns, contextTokens, cliContextWindow, pricing, onOpenDetail,
}: Pick<ModelMenuProps, "models" | "effectiveId" | "effectiveProvider"> & Pick<MobileSessionSheetBodyProps, "turns" | "contextTokens" | "cliContextWindow" | "pricing" | "onOpenDetail">) {
	const [turnsExpanded, setTurnsExpanded] = useState(false);
	// Session stats calculation — mirrors StatsBar exactly.
	const limits = useMemo(() => (models ? catalogLimits({ models: [...models] }) : undefined), [models]);
	const selectedKey = effectiveProvider && effectiveId ? `${effectiveProvider}:${effectiveId}` : undefined;
	const limit = contextLimitForModel(selectedKey, limits, cliContextWindow);
	const contextLabel = formatContextMeasurement(contextTokens, limit);
	const hasFreshTurns = turns.length > 0 && (pricing?.turnCount === undefined || turns.length === pricing.turnCount);
	const turnCount = hasFreshTurns ? turns.length : (pricing?.turnCount ?? turns.length);
	const cacheHitRate = useMemo(
		() => (hasFreshTurns ? sessionCacheHitRate({ turns: [...turns] }) : (pricing?.cacheHitRate ?? null)),
		[hasFreshTurns, turns, pricing?.cacheHitRate],
	);
	const { cost = 0, unpriced = turnCount, subscription = 0 } = pricing ?? {};
	const pricedCount = Math.max(0, turnCount - unpriced - subscription);
	const providers = pricing?.subscriptionProviders ?? subscriptionLabels(turns.map((turn) => turn.model));
	const cliBilled = hasFreshTurns
		? turns.some((turn) => turn.model.startsWith(`${CLAUDE_CODE_PROVIDER}:`))
		: Boolean(pricing?.cliBilled);
	const costLabel = planCostLabel(pricedCount > 0 ? cost : null, cliBilled ? [...providers, "CLI"] : providers);

	return (
		<section data-testid="mobile-session-stats" className="flex flex-col gap-1.5">
			<div className="px-1 text-xs font-medium text-muted-foreground">Session stats</div>
			<div className="overflow-hidden rounded-2xl border border-divider bg-control divide-y divide-divider">
				<div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-sm">
					<span className="text-muted-foreground">Context</span>
					<span data-testid="mobile-stats-context" className="tabular-nums font-medium text-card-foreground">
						{contextLabel}
					</span>
				</div>
				<div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-sm">
					<span className="text-muted-foreground">{subscription ? "Usage" : "Total cost"}</span>
					<span data-testid="mobile-stats-cost" className="tabular-nums font-medium text-card-foreground">
						{costLabel}
					</span>
				</div>
				{cacheHitRate !== null && (
					<div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-sm">
						<span className="text-muted-foreground">Cache hit rate</span>
						<span className="tabular-nums font-medium text-card-foreground">
							{(cacheHitRate * 100).toFixed(1)}%
						</span>
					</div>
				)}
				{unpriced > 0 && (
					<div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-sm">
						<span className="text-muted-foreground">Unpriced turns</span>
						<span className="tabular-nums font-medium text-card-foreground">{unpriced}</span>
					</div>
				)}
				{turnCount > 0 && (
					<div>
						<button
							type="button"
							aria-expanded={turnsExpanded}
							data-testid="mobile-stats-turns-toggle"
							onClick={() => {
								const next = !turnsExpanded;
								setTurnsExpanded(next);
								if (next && onOpenDetail && pricing?.turnCount !== undefined && turns.length !== pricing.turnCount) {
									onOpenDetail();
								}
							}}
							className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm transition-colors active:bg-row-pressed"
						>
							<span className="text-muted-foreground">Turns</span>
							<span className="flex items-center gap-1 tabular-nums text-muted-foreground">
								<span>{turnCount}</span>
								{turnsExpanded ? <ChevronUpIcon className="size-4" /> : <ChevronDownIcon className="size-4" />}
							</span>
						</button>
						{turnsExpanded && (
							<ul className="flex max-h-48 flex-col gap-1.5 overflow-y-auto border-t border-border/50 px-4 py-2.5 text-xs">
								{turns.length === 0 ? (
									<li><LoadingIndicator size="compact" label="Loading turns…" /></li>
								) : (
									turns.map((turn, i) => {
										const c = pricing?.turnCosts[turn.id] ?? null;
										return (
											<li key={`${turn.messageId}-${i}`} className="flex items-center justify-between gap-2">
												<span className="truncate text-muted-foreground">
													#{i + 1} · {prettyModel(turn.model, true)}
												</span>
												<span className="flex shrink-0 items-center gap-2 tabular-nums text-card-foreground">
													<span className="text-muted-foreground">{turn.steps.length} steps</span>
													<span>
														{turn.model.startsWith(`${CLAUDE_CODE_PROVIDER}:`)
															? "CLI"
															: subscriptionLabel(turn.model) ?? (c === null ? "—" : formatUsd(c))}
													</span>
												</span>
											</li>
										);
									})
								)}
							</ul>
						)}
					</div>
				)}
			</div>
		</section>
	);
}

/** UX-1 mobile sheet swipe-down dismiss rule (exported for unit tests). */
export function shouldCommitSheetDismiss(opts: {
	dy: number;
	dx: number;
	durationMs: number;
	startedInHeader: boolean;
	scrollTopAtStart: number;
}): boolean {
	if (!opts.startedInHeader && opts.scrollTopAtStart > 2) return false;
	if (opts.dy < 36) return false;
	if (Math.abs(opts.dx) > opts.dy * 0.85) return false;
	const velocity = opts.dy / Math.max(opts.durationMs, 1);
	return opts.dy >= 88 || (velocity >= 0.45 && opts.dy >= 36);
}

/** Pure fullscreen T3-Code-inspired session settings body (exportable for SSR/unit tests). */
export function MobileSessionSheetBody({
	chatId, title, modelMenu, speedValue, inheritedSpeed, pending, error,
	turns, contextTokens, cliContextWindow, pricing, onPickSpeed, onOpenDetail, onClose, closeBtnRef,
}: MobileSessionSheetBodyProps) {
	const { effectiveProvider, effectiveId } = modelMenu;
	const [speedOpen, setSpeedOpen] = useState(false);
	const speedTriggerRef = useRef<HTMLButtonElement>(null);
	const rememberFocus = useMenuSaveFocus(pending);
	const [dragY, setDragY] = useState(0);
	const [dragging, setDragging] = useState(false);
	const scrollBodyRef = useRef<HTMLDivElement>(null);
	const swipeRef = useRef<{
		startX: number;
		startY: number;
		lastX: number;
		lastY: number;
		startTime: number;
		startedInHeader: boolean;
		scrollTopAtStart: number;
		locked: boolean;
	} | null>(null);

	const beginSwipe = useCallback((e: React.TouchEvent, startedInHeader: boolean) => {
		swipeRef.current = null;
		if (e.touches.length !== 1) return;
		const resultList = e.target instanceof Element ? e.target.closest("[data-lh-model-results] ul") : null;
		const scrollTopAtStart = Math.max(scrollBodyRef.current?.scrollTop ?? 0, resultList?.scrollTop ?? 0);
		if (!startedInHeader && scrollTopAtStart > 2) return;
		const touch = e.touches[0]!;
		swipeRef.current = {
			startX: touch.clientX,
			startY: touch.clientY,
			lastX: touch.clientX,
			lastY: touch.clientY,
			startTime: Date.now(),
			startedInHeader,
			scrollTopAtStart,
			locked: false,
		};
	}, []);

	const moveSwipe = useCallback((e: React.TouchEvent) => {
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
			if (!swipe.startedInHeader && (scrollBodyRef.current?.scrollTop ?? 0) > 2) {
				swipeRef.current = null;
				return;
			}
			swipe.locked = true;
			setDragging(true);
		}
		setDragY(Math.max(0, dy));
	}, []);

	const endSwipe = useCallback(() => {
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
				startedInHeader: swipe.startedInHeader,
				scrollTopAtStart: swipe.scrollTopAtStart,
			})
		) {
			onClose();
		}
	}, [onClose]);

	const speeds = supportedModelSpeeds(effectiveProvider ?? "", effectiveId ?? "");
	const effectiveSpeed = resolveModelSpeed(effectiveProvider ?? "", effectiveId ?? "", speedValue ?? inheritedSpeed);
	const speedSummary = effectiveSpeed ? SPEED_LABEL[effectiveSpeed] : null;
	const showStats = Boolean(chatId || turns.length > 0);

	return (
		<div
			data-testid="mobile-session-sheet"
			onFocusCapture={rememberFocus}
			onKeyDown={event => {
				if (cycleModelPickerFocus(event) || !(event.target instanceof Element)) return;
				const picker = event.currentTarget.querySelector<HTMLElement>("[data-lh-model-picker]");
				const step = picker?.querySelector<HTMLElement>("section");
				if (step && (picker?.contains(event.target) || event.target.closest("header"))) walkMenuButtons(event, step);
			}}
			className="flex h-full w-full flex-col bg-background text-foreground"
			style={dragY > 0 || dragging ? {
				transform: `translateY(${dragY}px)`,
				transition: dragging ? "none" : "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
			} : undefined}
		>
			{/* Header: T3 Code exact geometry (54px + safe-area-top, subtle iOS grabber, circular ✕ and ✓) */}
			<header
				className="lh-mobile-fs-header shrink-0 border-b border-divider bg-background"
				onTouchStart={(e) => beginSwipe(e, true)}
				onTouchMove={moveSwipe}
				onTouchEnd={endSwipe}
				onTouchCancel={endSwipe}
			>
				<div className="flex justify-center pt-1.5" aria-hidden>
					<span data-testid="mobile-session-sheet-grabber" className="h-1 w-9 rounded-full bg-muted-foreground/30" />
				</div>
				<div className="flex h-[50px] items-center justify-between gap-3 px-4">
					<button
						ref={closeBtnRef}
						type="button"
						aria-label="Close session settings"
						data-testid="mobile-session-sheet-close"
						onClick={onClose}
						className="flex size-10 shrink-0 items-center justify-center rounded-full border border-control-edge bg-control text-foreground transition-colors active:bg-row-pressed"
					>
						<XIcon className="size-4" />
					</button>
					<h2 className="min-w-0 truncate text-base font-semibold tracking-tight">
						{title ?? (chatId ? "Session settings" : "Model & options")}
					</h2>
					<button
						type="button"
						aria-label="Done"
						data-testid="mobile-session-sheet-done"
						onClick={onClose}
						className="flex size-10 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-opacity active:opacity-80"
					>
						<CheckIcon className="size-4" />
					</button>
				</div>
			</header>

			{/* Scrollable body */}
			<div
				ref={scrollBodyRef}
				onTouchStart={(e) => beginSwipe(e, false)}
				onTouchMove={moveSwipe}
				onTouchEnd={endSwipe}
				onTouchCancel={endSwipe}
				className="lh-mobile-sheet-footer min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3"
			>
				<div className="flex flex-col gap-4 pb-3">
					{error && (
						<p role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive">
							{error}
						</p>
					)}

					<div data-testid="mobile-session-models" className="rounded-2xl border border-divider bg-control">
						<ModelMenuList {...modelMenu} steps disabled={pending} />
					</div>
					{speedSummary && (
						<section aria-label="Speed" className="overflow-hidden rounded-2xl border border-divider bg-control">
							<button ref={speedTriggerRef} type="button" data-testid="mobile-option-speed" disabled={pending} aria-expanded={speedOpen}
								onClick={() => setSpeedOpen(!speedOpen)}
								className="flex min-h-12 w-full items-center justify-between gap-3 px-4 text-left text-sm active:bg-row-pressed">
								<span className="font-medium text-card-foreground">Speed</span>
								<span className="flex items-center gap-1.5 text-muted-foreground">{speedSummary}
									{speedOpen ? <ChevronUpIcon className="size-4" /> : <ChevronRightIcon className="size-4" />}
								</span>
							</button>
							{speedOpen && <div className="border-t border-divider px-2 py-1.5">
								{speeds.map(speed => (
									<button key={speed} type="button" data-testid={`mobile-speed-option-${speed}`}
										disabled={pending} aria-pressed={speed === effectiveSpeed} onClick={() => {
											speedTriggerRef.current?.focus({ preventScroll: true });
											onPickSpeed(speed);
											setSpeedOpen(false);
										}}
										className="flex min-h-11 w-full items-center justify-between rounded-xl px-3 text-left text-sm active:bg-row-pressed aria-pressed:bg-row-selected">
										{SPEED_LABEL[speed]}
										{speed === effectiveSpeed && <CheckIcon aria-hidden className="size-4" />}
									</button>
								))}
							</div>}
						</section>
					)}
					{showStats && <SessionStatsCard {...modelMenu} turns={turns} contextTokens={contextTokens}
						cliContextWindow={cliContextWindow} pricing={pricing} onOpenDetail={onOpenDetail} />}
				</div>
			</div>

		</div>
	);
}

/** Session settings for the active input on every screen size. */
export function MobileSessionControl({
	chatId,
	draft,
	turns = [],
	contextTokens = null,
	cliContextWindow = null,
	pricing,
	onModelChange,
	onOpenDetail,
	statsPortalHostRef: _statsPortalHostRef,
	children,
}: {
	children?: React.ReactNode;
	chatId?: string;
	draft?: DraftModelSelection;
	turns?: readonly TurnUsage[];
	contextTokens?: number | null;
	cliContextWindow?: ReturnType<typeof cliContextWindowOf>;
	pricing?: SessionPricing;
	onModelChange?: (model: string | undefined) => void;
	onOpenDetail?: () => void;
	statsPortalHostRef?: RefObject<HTMLElement | null>;
}) {
	const narrow = useNarrowViewport();
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const interactions = useOptionalInteractionLayers();
	const closeBtnRef = useRef<HTMLButtonElement>(null);
	const {
		catalog,
		refresh,
		speedValue,
		strong,
		effectiveId,
		effectiveProvider,
		levels,
		effectiveLevel,
		error,
		pending,
		setError,
		apply,
		pickModel,
		pickSpeed,
		pickStrong,
		followsStrong,
		readRecord,
	} = useSessionModelState({ chatId, draft, onModelChange });

	const handleOpen = useCallback(() => {
		setError(null);
		// Avoid hammering /api/models mid-turn when the catalog is already hydrated.
		if (!catalog) refresh();
		readRecord(true);
		setOpen(true);
	}, [catalog, refresh, readRecord, setError]);

	useEffect(() => {
		const openPicker = () => {
			if (isInputShortcutScopeEligible(triggerRef.current, interactions)) handleOpen();
		};
		const cycleThinking = () => {
			if (!levels.length || !isInputShortcutScopeEligible(triggerRef.current, interactions)) return;
			const index = effectiveLevel === undefined ? -1 : levels.indexOf(effectiveLevel);
			const next = levels[(index + 1) % levels.length];
			if (next !== undefined) void apply(effectiveProvider ?? "", effectiveId ?? "", next);
		};
		window.addEventListener("lh:kbd-open-model-picker", openPicker);
		window.addEventListener("lh:kbd-cycle-thinking", cycleThinking);
		return () => {
			window.removeEventListener("lh:kbd-open-model-picker", openPicker);
			window.removeEventListener("lh:kbd-cycle-thinking", cycleThinking);
		};
	}, [interactions, handleOpen, levels, effectiveLevel, effectiveProvider, effectiveId, apply]);

	const handleClose = useCallback(() => {
		setOpen(false);
		return "closed" as const;
	}, []);

	const activeLabel = effectiveId
		? `${prettyModel(effectiveId)}${effectiveLevel ? `, ${THINKING_LABEL[effectiveLevel] ?? effectiveLevel}` : ""}`
		: "Choose model";

	const strongModel = strong?.model;
	const strongName = catalog?.models.find(m => m.id === strongModel?.id && m.provider === strongModel?.provider)?.name;
	const menuProps: SessionMenuProps = {
		modelMenu: {
			models: catalog?.models, providers: catalog?.providers, effectiveId, effectiveProvider,
			onPick: pickModel,
			reasoning: { effectiveLevel, onPick: (model, level) => apply(model.provider, model.id, level) },
			inherit: strongModel ? {
				label: "Use Strong", modelName: strongName ?? prettyModel(strongModel.id),
				selected: followsStrong, onPick: pickStrong,
			} : undefined,
		},
		chatId, error, pending, speedValue, inheritedSpeed: strong?.speed,
		onPickSpeed: pickSpeed,
	};
	const statsProps = { turns, contextTokens, cliContextWindow, pricing, onOpenDetail };
	const trigger = (
		<Hint label={effectiveId ? `Model settings · ${activeLabel}` : "Choose a model"} action="open-model-picker">
			<button
				type="button"
				ref={triggerRef}
				data-testid="mobile-session-settings-trigger"
				aria-label={`Session settings (${activeLabel})`}
				aria-expanded={open}
				aria-haspopup="dialog"
				onClick={open ? handleClose : handleOpen}
				className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors active:bg-row-pressed hover:text-foreground"
			>
				<SparklesIcon className="size-4" aria-hidden />
			</button>
		</Hint>
	);
	return (
		<>
			{children ? <DockSettingsContext.Provider value={trigger}>{children}</DockSettingsContext.Provider> : trigger}

			{!narrow ? open && (
				<SessionModelMenu {...menuProps} anchorRef={triggerRef} onClose={handleClose}
					stats={chatId || turns.length ? <SessionStatsCard {...menuProps.modelMenu} {...statsProps} /> : undefined} />
			) : (
				<HostDialog
					open={open}
					onClose={handleClose}
					initialFocusRef={closeBtnRef}
					aria-label={chatId ? "Session settings" : "Model & options"}
					backdropProps={{
						className: "fixed inset-0 z-50 bg-background",
						"data-testid": "mobile-session-sheet-backdrop",
					}}
					frame={
						<div className="h-full w-full overflow-hidden bg-background" />
					}
				>
					<MobileSessionSheetBody {...menuProps} {...statsProps} onClose={handleClose} closeBtnRef={closeBtnRef} />
				</HostDialog>
			)}
		</>
	);
}
