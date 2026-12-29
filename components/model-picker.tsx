"use client";

import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import type { ChatSettings, ModelCatalogEntry, ModelCatalogResponse } from "@/src/core";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { prettyModel } from "@/components/usage-format";
import { MODEL_MENU_CLASS, ModelMenuList, ThinkingMenuList } from "@/components/settings/model-menu";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { isShownOnPage } from "@/components/plugin-input-focus";
import { Hint } from "@/components/ui/hint";
import { useSettingsSaved } from "@/components/settings-signal";
import { fetchSettingsSwr, fetchSwr, getSwrData, invalidateSwr, setSwrData, subscribeSwr, SWR_KEYS, type SettingsApiPayload } from "@/components/client-swr";
import { connectedModelEntry, useModelCatalog } from "@/components/model-catalog";
import { resolveModelSpeed, supportedModelSpeeds } from "@/src/core";
import { SPEED_LABEL, SpeedControl } from "./settings/speed-menu";
export { useModelCatalog } from "@/components/model-catalog";
import { defaultOrderLevel, populateLevel, supportedThinkingLevel, THINKING_LABEL } from "@/components/thinking-default";

/** A server-read display seed, not the record which authorizes sends/picks. */
type ModelDisplaySeed = ChatSettings & { levels?: readonly ThinkingLevel[] };
export const ComposerModelSeed = createContext<ModelDisplaySeed | undefined>(undefined);

export function ComposerModelDisplay({ seed, children }: { seed: ModelDisplaySeed; children: ReactNode }) {
	return <ComposerModelSeed.Provider value={seed}>{children}</ComposerModelSeed.Provider>;
}

export function composerModelLabel(id?: string) {
	return id ? prettyModel(id) : "Model";
}

/** The UI uses a monospace font. For an id that needs font fallback, budget
 * two cells per non-ASCII code point; the stacked pill still fits the real
 * painted name and applies ellipsis only when that space actually runs out. */
export function modelLabelCells(label: string) {
	return [...label].reduce((cells, char) => cells + (/^[\x20-\x7e—]$/.test(char) ? 1 : 2), 0);
}

export function longestThinkingLabel(levels?: readonly ThinkingLevel[], level?: ThinkingLevel) {
	return Math.max("Thinking".length, level ? (THINKING_LABEL[level] ?? level).length : 0,
		...(levels ?? Object.keys(THINKING_LABEL)).map(item => (THINKING_LABEL[item] ?? item).length));
}

export function longestSpeedLabel(provider?: string, id?: string) {
	return Math.max(0, ...supportedModelSpeeds(provider ?? "", id ?? "").map(speed => modelLabelCells(SPEED_LABEL[speed])));
}

/** provider:id → known contextWindow over the cached catalog, mirroring
 * the server's catalogContextLimits join. CLI aliases have no global
 * denominator: the stats bar uses that session's actual CLI report instead.
 * Missing limits always render usage-only, without a hardcoded fallback. */
export function catalogLimits(catalog: Pick<ModelCatalogResponse, "models">): Map<string, number> {
	return new Map(catalog.models.flatMap((m) => m.contextWindow === null ? [] : [[`${m.provider}:${m.id}`, m.contextWindow] as const]));
}

const CHAT_SETTINGS_SAVED_EVENT = "lh:chat-settings-saved";
const subscribeModels = (notify: () => void) => subscribeSwr(SWR_KEYS.settings, notify);
const readSettings = () => getSwrData<SettingsApiPayload>(SWR_KEYS.settings);
const serverValue = () => undefined;
type ChatModelRecord = { settings?: ChatSettings };

export interface DraftModelSelection {
	settings: ChatSettings;
	onChange: (next: ChatSettings) => void;
}

/** An empty selection follows all three Strong preferences at turn time. */
export function useSessionModelState({
	chatId,
	draft,
	onModelChange,
}: {
	chatId?: string;
	draft?: DraftModelSelection;
	onModelChange?: (model: string | undefined) => void;
}) {
	const { catalog, refresh } = useModelCatalog();
	const onDraftChange = draft?.onChange;
	const [localDraft, setLocalDraft] = useState<ChatSettings>({});
	const settings = useSyncExternalStore(subscribeModels, readSettings, serverValue);
	const models = settings?.settings?.models;
	// A loaded record without settings inherits Strong. An unknown record
	// must not display a different choice while the session is loading.
	const chatKey = chatId ? SWR_KEYS.chatSettings(chatId) : undefined;
	const session = useSyncExternalStore(
		useCallback((notify: () => void) => chatKey ? subscribeSwr(chatKey, notify) : () => {}, [chatKey]),
		() => chatKey ? getSwrData<ChatModelRecord>(chatKey) : undefined,
		serverValue,
	);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	const saving = useRef(false);

	const readRecord = useCallback((force = false) => {
		if (chatId && chatKey) {
			void fetchSwr<ChatModelRecord>(
				chatKey,
				async () => {
					const r = await fetch(`/api/chats/${encodeURIComponent(chatId)}?view=settings`);
					if (!r.ok) throw new Error(`session read failed: ${r.status}`);
					return (await r.json()) as ChatModelRecord;
				},
				{ force, freshMs: force ? 0 : 15_000, persist: true },
			).catch(() => {}); // Keep the last confirmed record on read failure.
		}
		void fetchSettingsSwr({ force, freshMs: force ? 0 : 15_000 }).catch(() => {});
	}, [chatId, chatKey]);

	useEffect(() => {
		readRecord(false);
	}, [readRecord]);

	useSettingsSaved((section) => {
		if (section === "models") readRecord(true);
	});

	useEffect(() => {
		if (!chatId || !chatKey) return;
		const onChatSaved = (event: Event) => {
			const detail = (event as CustomEvent<{ chatId?: string; settings?: ChatSettings }>).detail;
			if (detail?.chatId === chatId && getSwrData<ChatModelRecord>(chatKey)?.settings !== detail.settings) {
				invalidateSwr(chatKey);
				setSwrData(chatKey, { settings: detail.settings }, { persist: true });
			}
		};
		window.addEventListener(CHAT_SETTINGS_SAVED_EVENT, onChatSaved);
		return () => window.removeEventListener(CHAT_SETTINGS_SAVED_EVENT, onChatSaved);
	}, [chatId, chatKey]);

	const strong = models?.strong;
	const selection = chatId ? session?.settings : draft?.settings ?? localDraft;
	const loaded = !chatId || !!session;
	const model = loaded ? selection?.model ?? strong?.model : undefined;
	const effectiveId = model?.id;
	const effectiveProvider = model?.provider;
	useEffect(() => {
		onModelChange?.(effectiveProvider && effectiveId ? `${effectiveProvider}:${effectiveId}` : undefined);
	}, [effectiveProvider, effectiveId, onModelChange]);
	const storedLevel = loaded ? selection?.thinkingLevel ?? strong?.thinkingLevel : undefined;
	const followsStrong = loaded && !selection?.model && !selection?.thinkingLevel && !selection?.speed;
	const entry = connectedModelEntry(catalog, model);
	const levels = entry?.supportedLevels ?? [];
	const effectiveLevel = entry ? supportedThinkingLevel(storedLevel, levels) : storedLevel;

	const saveSelection = useCallback(
		async (next: ChatSettings) => {
			if (saving.current) return false;
			setError(null);
			if (!chatId || !chatKey) {
				(onDraftChange ?? setLocalDraft)(next);
				return true;
			}
			saving.current = true;
			setPending(true);
			try {
				const res = await fetch(`/api/chats/${chatId}/settings`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(next),
				});
				if (!res.ok) {
					const body = (await res.json().catch(() => ({}))) as { error?: string };
					setError(body.error ?? `settings rejected (${res.status})`);
					return false;
				}
				const stored = (await res.json().catch(() => null)) as { settings?: ChatSettings } | null;
				const nextSettings = stored?.settings;
				if (!nextSettings || typeof nextSettings !== "object" || Array.isArray(nextSettings) ||
					nextSettings.model?.provider !== next.model?.provider || nextSettings.model?.id !== next.model?.id ||
					(next.thinkingLevel === undefined ? nextSettings.thinkingLevel !== undefined : typeof nextSettings.thinkingLevel !== "string") ||
					nextSettings.speed !== next.speed) {
					setError("Could not confirm saved session settings.");
					return false;
				}
				// Invalidate pre-write reads before publishing the accepted choice.
				invalidateSwr(chatKey);
				setSwrData(chatKey, { settings: nextSettings }, { persist: true });
				window.dispatchEvent(new CustomEvent(CHAT_SETTINGS_SAVED_EVENT, { detail: { chatId, settings: nextSettings } }));
				return true;
			} catch {
				setError("Could not reach the server — try again.");
				return false;
			} finally {
				saving.current = false;
				setPending(false);
			}
		},
		[chatId, chatKey, onDraftChange],
	);

	const apply = useCallback(
		(provider: string, id: string, level: ThinkingLevel | undefined) => {
			const speed = resolveModelSpeed(provider, id, selection?.speed ?? strong?.speed);
			return saveSelection({ model: { provider, id }, thinkingLevel: level, speed });
		},
		[selection?.speed, strong?.speed, saveSelection],
	);

	const pickModel = useCallback((m: ModelCatalogEntry) => {
		const nextLevel = chatId ? populateLevel(storedLevel, m.supportedLevels) : supportedThinkingLevel(storedLevel, m.supportedLevels);
		return apply(m.provider, m.id, nextLevel);
	}, [chatId, storedLevel, apply]);

	const pickSpeed = useCallback((speed: ChatSettings["speed"]) => {
		if (!model) return Promise.resolve(false);
		return saveSelection({ model, thinkingLevel: effectiveLevel, speed });
	}, [model, effectiveLevel, saveSelection]);

	return {
		catalog,
		refresh,
		models,
		recordReady: chatId ? !!(session && (settings || (session.settings?.model && session.settings.thinkingLevel !== undefined))) : !!settings,
		session,
		strong,
		effectiveId,
		effectiveProvider,
		followsStrong,
		pickStrong: () => saveSelection({}),
		speedValue: selection?.speed,
		readRecord,
		storedLevel,
		entry,
		levels,
		effectiveLevel,
		error,
		pending,
		setError,
		apply,
		pickModel,
		pickSpeed,
	};
}

export function ModelControl({ chatId, onModelChange, seed, onFit }: {
	chatId?: string;
	onModelChange?: (model: string | undefined) => void;
	seed?: ModelDisplaySeed;
	onFit?: (modelCells: number, thinkingCells: number, speedCells: number) => void;
}) {
	const [open, setOpen] = useState<"model" | "thinking" | null>(null);
	const menuVersion = useRef(0);
	useLayoutEffect(() => { menuVersion.current++; }, [open]);
	function closeAfterSave(save: Promise<boolean>) {
		const version = menuVersion.current;
		void save.then(saved => { if (saved && version === menuVersion.current) setOpen(null); });
	}
	const {
		catalog,
		refresh,
		speedValue,
		recordReady,
		pickStrong,
		followsStrong,
		strong,
		effectiveId,
		effectiveProvider,
		entry,
		levels,
		effectiveLevel,
		error,
		pending,
		setError,
		apply,
		pickModel,
		pickSpeed,
	} = useSessionModelState({ chatId, onModelChange });
	const containerRef = useRef<HTMLDivElement>(null);
	const interactions = useInteractionLayers();

	// Catalog validation and shortcuts still use the live record above. Seed
	// the paint and row budget together so even the pre-hydration toolbar has
	// the right height. Learning a ladder from GET /api/models must not restack
	// it; a different model is the only thing that starts a different budget.
	const useSeed = !recordReady && !!seed;
	const displayId = useSeed ? seed.model?.id : effectiveId;
	const displayProvider = useSeed ? seed.model?.provider : effectiveProvider;
	const displayLevel = useSeed
		? seed.thinkingLevel ?? (seed.levels && defaultOrderLevel(seed.levels))
		: effectiveLevel;
	const displayLabel = composerModelLabel(displayId);
	const thinkingLabel = displayLevel === undefined ? "Thinking" : (THINKING_LABEL[displayLevel] ?? displayLevel);
	const fitIdentity = useRef(seed?.model ? `${seed.model.provider}:${seed.model.id}` : undefined);
	useLayoutEffect(() => {
		const identity = displayProvider && displayId ? `${displayProvider}:${displayId}` : undefined;
		if (fitIdentity.current === identity) return;
		fitIdentity.current = identity;
		onFit?.(modelLabelCells(displayLabel), longestThinkingLabel(entry?.supportedLevels, displayLevel), longestSpeedLabel(displayProvider, displayId));
	}, [displayProvider, displayId, displayLabel, entry, displayLevel, onFit]);

	// The intuitive dropdown contract (owner, stats-control round 1): any
	// click outside the open menu — or an Esc keypress — closes it. The
	// menu's own surface keeps it open: the toggle buttons live inside the
	// container, and the menu BODY lives in a portal on document.body
	// (MenuShell) — never a container descendant, so its rows are carved
	// out via [data-lh-menu] (the settings sections' discipline; without
	// it a row's pointerdown counts as outside and eats the pick —
	// live-caught in the fix wave, broken since the MenuShell migration).
	useEffect(() => {
		if (open === null) return;
		const onPointerDown = (e: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || !containerRef.current?.contains(popup.anchorRef?.current ?? null) || !interactions.isElementEligible(popup.rootRef.current)) return;
			const t = e.target as Element;
			if (t instanceof Element && t.closest("[data-lh-menu]")) return;
			if (containerRef.current && !containerRef.current.contains(t)) {
				setOpen(null);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
		};
	}, [open, interactions]);

	// Shortcut seams (keyboard wave A): ⌘K opens the model menu (the
	// universal command convention); Shift+Tab cycles the thinking level
	// up the ladder (wrapping) — the owner's replacement for browser
	// tab-focus. Both work from any focus, including mid-typing.
	useEffect(() => {
		const onOpenPicker = () => {
			if (!isShownOnPage(containerRef.current, interactions) && !interactions?.isPopupOrigin(containerRef.current)) return;
			setOpen("model");
			setError(null);
			refresh(); // mid-session key changes widen the menu (cache fix)
		};
		window.addEventListener("lh:kbd-open-model-picker", onOpenPicker);
		return () => window.removeEventListener("lh:kbd-open-model-picker", onOpenPicker);
	}, [refresh, interactions, setError]);

	useEffect(() => {
		const onCycleThinking = () => {
			if (!isShownOnPage(containerRef.current, interactions) && !interactions?.isPopupOrigin(containerRef.current)) return;
			if (levels.length === 0) return;
			const idx = effectiveLevel === undefined ? -1 : levels.indexOf(effectiveLevel);
			const next = levels[(idx + 1) % levels.length];
			if (next === undefined) return;
			apply(effectiveProvider ?? "", effectiveId ?? "", next);
		};
		window.addEventListener("lh:kbd-cycle-thinking", onCycleThinking);
		return () => window.removeEventListener("lh:kbd-cycle-thinking", onCycleThinking);
	}, [levels, effectiveLevel, effectiveProvider, effectiveId, apply, interactions]);

	// Stale-while-revalidate on manual open too (⌘K covers the keyboard
	// path above): the cached list shows instantly, the fresh federation
	// swaps in when it lands.
	const openMenu = (kind: "model" | "thinking") => {
		setOpen((o) => (o === kind ? null : kind));
		setError(null);
		if (kind === "model") refresh();
	};

	return (
		<div ref={containerRef} className="lh-composer-model relative flex items-center gap-1.5 [&>span]:min-w-0 [&>span>button]:min-w-0" data-testid="model-control"
			style={{ "--lh-thinking-label-width": `${modelLabelCells(thinkingLabel)}ch` } as CSSProperties}>
			<Hint
				label={displayId ? `${displayProvider ? `${displayProvider}:` : ""}${displayId}` : "Model selector"}
				action="open-model-picker"
				side="bottom"
			>
				<button
				type="button"
				data-testid="stats-model"
				onClick={() => openMenu("model")}
				aria-expanded={open === "model"}
				// Chrome look (owner, fix wave round 3): matches the graph
				// view's floating top-right buttons (import notes, gear,
				// coverage) — blurred, fuller opacity, shadowed — so the
				// graph no longer bleeds through these pills.
				className="flex items-center gap-1.5 rounded-full border border-control-edge bg-control px-2.5 py-1 max-md:min-h-9 shadow-lg transition-colors hover:border-border hover:bg-row-hover"
			>
				<span className="text-card-foreground">{displayLabel}</span>
				<span aria-hidden className="text-xs text-muted-foreground">▾</span>
			</button>
			</Hint>
			<Hint
				// "Thinking" + its real shortcut via the registry (owner interlude
				// 2026-09-25): ⇧⇥ cycles the level, so "Thinking (⇧⇥)" —
				// rebind-live like every Hint suffix.
				label="Thinking"
				action="cycle-thinking"
				side="bottom"
			>
				<button
				type="button"
				data-testid="stats-thinking"
				onClick={() => {
					// No model picked → nothing to set a level FOR: the click
					// is a no-op, never an empty menu.
					if (entry === undefined) return;
					openMenu("thinking");
				}}
				aria-expanded={open === "thinking"}
				// Chrome look (owner, fix wave round 3): matches the graph
				// view's floating top-right buttons (import notes, gear,
				// coverage) — blurred, fuller opacity, shadowed — so the
				// graph no longer bleeds through these pills.
				className="flex items-center gap-1.5 rounded-full border border-control-edge bg-control px-2.5 py-1 max-md:min-h-9 shadow-lg transition-colors hover:border-border hover:bg-row-hover"
			>
				{/* Just the level — the button reads like the model button reads
				   the model name (owner, stats-control round 1). */}
				<span className="text-card-foreground">
					{thinkingLabel}
				</span>
				<span aria-hidden className="text-xs text-muted-foreground">▾</span>
			</button>
			</Hint>

			<SpeedControl provider={effectiveProvider} modelId={effectiveId}
				value={speedValue}
				inherited={strong?.speed}
				testid="stats-speed" compact onOpen={() => setOpen(null)}
				onPick={speed => closeAfterSave(pickSpeed(speed))}
			/>

			{/* The shared dropdown body (extracted 2026-09-20): the agent
			    settings' slot selects and the setup dialog use the exact same
			    one. */}
			{open === "model" && (
				<MenuShell
					anchorRef={containerRef}
					testid="model-menu" onClose={() => { setOpen(null); return "closed"; }}
					pending={pending}
					preferredSide="up"
					menuClass={MODEL_MENU_CLASS}
				>
					{error && <div role="alert" className="mb-1.5 text-destructive">{error}</div>}
					<ModelMenuList
						models={catalog?.models}
						providers={catalog?.providers}
						effectiveId={effectiveId}
						effectiveProvider={effectiveProvider}
						onPick={pickModel}
						disabled={pending}
						inherit={strong?.model ? {
							label: "Use Strong", modelName: prettyModel(strong.model.id),
							selected: followsStrong, onPick: () => closeAfterSave(pickStrong()),
						} : undefined}
						reasoning={{ effectiveLevel, onPick: (model, level) => closeAfterSave(apply(model.provider, model.id, level)) }}
					/>
				</MenuShell>
			)}

			{open === "thinking" && (
				<MenuShell
					anchorRef={containerRef}
					testid="thinking-menu" onClose={() => { setOpen(null); return "closed"; }}
					pending={pending}
					preferredSide="up"
					menuClass="flex w-44 flex-col gap-0.5 rounded-xl border lh-menu-surface p-2 text-xs shadow-xl"
				>
					<ThinkingMenuList
						levels={catalog ? levels : []}
						effectiveLevel={effectiveLevel}
						disabled={pending}
						loading={!catalog}
						onPick={(level) => closeAfterSave(apply(effectiveProvider ?? "", effectiveId ?? "", level))}
						empty={effectiveId ? `${prettyModel(effectiveId)} has no thinking levels.` : "Pick a model first."}
					/>
					{error && <div className="mt-1 text-destructive">{error}</div>}
				</MenuShell>
			)}
		</div>
	);
}
