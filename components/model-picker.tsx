"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatSettings, ModelCatalogEntry, ModelCatalogResponse, ModelsSettings, UserSettings } from "@/src/core";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { prettyModel } from "@/components/usage-format";
import { ModelMenuList, ThinkingMenuList } from "@/components/settings/model-menu";
import { composeSlotModel } from "@/components/settings/agent-section";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { isInputShortcutScopeEligible } from "@/components/plugin-input-focus";
import { Hint } from "@/components/ui/hint";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { fetchSettingsSwr, fetchSwr, getSwrData, setSwrData, SWR_KEYS, type SettingsApiPayload } from "@/components/client-swr";
import { useModelCatalog } from "@/components/model-catalog";
import { resolveModelSpeed } from "@/src/core";
import { SpeedControl } from "./settings/speed-menu";
export { useModelCatalog } from "@/components/model-catalog";
import { defaultOrderLevel, populateLevel, THINKING_LABEL } from "@/components/thinking-default";

/** provider:id → known contextWindow over the cached catalog, mirroring
 * the server's catalogContextLimits join. CLI aliases have no global
 * denominator: the stats bar uses that session's actual CLI report instead.
 * Missing limits always render usage-only, without a hardcoded fallback. */
export function catalogLimits(catalog: Pick<ModelCatalogResponse, "models">): Map<string, number> {
	return new Map(catalog.models.flatMap((m) => m.contextWindow === null ? [] : [[`${m.provider}:${m.id}`, m.contextWindow] as const]));
}

/**
 * THE CONVERSATION MODEL CONTROL — dual-bound (owner, per-session models,
 * 2026-09-28). WITH a chatId (the in-session stats bar): the pills bind
 * THE SESSION'S OWN record — reads GET /api/chats/:id (its settings field;
 * a legacy unstamped record falls back to the strong slot's display,
 * exactly what the engine resolves), writes PUT /api/chats/:id/settings
 * (validated + level-clamped server-side). The session owns its model +
 * thinking level from birth; the strong slot never reaches it again.
 *
 * WITHOUT a chatId (the draft surfaces — home + /chat/new): the pills
 * bind the STRONG SLOT (reads the raw models section, GET /api/settings;
 * writes PUT /api/settings/models via composeSlotModel — the same seam
 * the settings Agent section and the SetupDialog write): picking there IS
 * changing the new-session default. Unpicked reads "—" (the
 * no-factory-fallback language: the UI never presents a default model).
 */
const CHAT_SETTINGS_SAVED_EVENT = "lh:chat-settings-saved";

export function useSessionModelState({
	chatId,
	onModelChange,
	onSaved,
}: {
	chatId?: string;
	onModelChange?: (model: string | undefined) => void;
	onSaved?: () => void;
}) {
	const { catalog, refresh } = useModelCatalog();
	const [models, setModels] = useState<ModelsSettings>();
	// A successful read with no settings is a legacy session; undefined
	// means no session record is known yet, not permission to inherit Strong.
	const [session, setSession] = useState<{ settings?: ChatSettings }>();
	const [error, setError] = useState<string | null>(null);

	// Hydrate the same markup as the server, then restore the saved selection before paint.
	useLayoutEffect(() => {
		setModels(getSwrData<SettingsApiPayload>(SWR_KEYS.settings)?.settings?.models);
		setSession(chatId ? getSwrData<{ settings?: ChatSettings }>(SWR_KEYS.chatSettings(chatId)) : undefined);
	}, [chatId]);

	const readRecord = useCallback((force = false) => {
		if (chatId) {
			fetchSwr<{ settings?: ChatSettings }>(
				SWR_KEYS.chatSettings(chatId),
				async () => {
					const r = await fetch(`/api/chats/${encodeURIComponent(chatId)}?view=settings`);
					if (!r.ok) throw new Error(`session read failed: ${r.status}`);
					return (await r.json()) as { settings?: ChatSettings };
				},
				{ force, freshMs: force ? 0 : 15_000, persist: true },
			)
				.then((body) => setSession({ settings: body.settings }))
				.catch(() => {
					/* same read-only posture as a models-section failure */
				});
		}
		fetchSettingsSwr({ force, freshMs: force ? 0 : 15_000 })
			.then((body) => setModels(body.settings?.models ?? undefined))
			.catch(() => {
				/* the record fetch failing leaves the control read-only */
			});
	}, [chatId]);

	useEffect(() => {
		readRecord(false);
	}, [readRecord]);

	useSettingsSaved((section) => {
		if (section === "models") readRecord(true);
	});

	useEffect(() => {
		if (!chatId) return;
		const onChatSaved = (event: Event) => {
			const detail = (event as CustomEvent<{ chatId?: string; settings?: ChatSettings }>).detail;
			if (detail?.chatId === chatId) {
				setSession({ settings: detail.settings });
				setSwrData(SWR_KEYS.chatSettings(chatId), { settings: detail.settings }, { persist: true });
			}
		};
		window.addEventListener(CHAT_SETTINGS_SAVED_EVENT, onChatSaved);
		return () => window.removeEventListener(CHAT_SETTINGS_SAVED_EVENT, onChatSaved);
	}, [chatId]);

	const strong = models?.strong;
	const override: ChatSettings | undefined = chatId
		? session ? {
				model: session.settings?.model ?? strong?.model,
				thinkingLevel: session.settings?.thinkingLevel ?? strong?.thinkingLevel,
				speed: session.settings?.speed ?? strong?.speed,
			} : undefined
		: strong;
	const effectiveId = override?.model?.id;
	const effectiveProvider = override?.model?.provider;
	useEffect(() => {
		onModelChange?.(effectiveProvider && effectiveId ? `${effectiveProvider}:${effectiveId}` : undefined);
	}, [effectiveProvider, effectiveId, onModelChange]);
	const storedLevel = override?.thinkingLevel;
	const entry = catalog?.models.find(
		(m) => m.id === effectiveId && m.provider === effectiveProvider,
	);
	const levels = entry?.supportedLevels ?? [];
	const effectiveLevel = storedLevel ?? (entry ? defaultOrderLevel(levels) : undefined);

	const save = useCallback(
		async (next: ModelsSettings) => {
			setError(null);
			try {
				const res = await fetch("/api/settings/models", {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(next),
				});
				if (!res.ok) {
					const body = (await res.json().catch(() => ({}))) as { error?: string };
					setError(body.error ?? `settings rejected (${res.status})`);
					return;
				}
				const payload = (await res.json().catch(() => null)) as { settings?: UserSettings; fileAccessError?: string | null } | null;
				const stored = payload?.settings?.models;
				if (payload?.settings) {
					setSwrData<SettingsApiPayload>(SWR_KEYS.settings, { settings: payload.settings, fileAccessError: payload.fileAccessError ?? null });
				}
				setModels(stored ?? next);
				onSaved?.();
				notifySettingsSaved("models");
			} catch {
				setError("Could not reach the server — try again.");
			}
		},
		[onSaved],
	);

	const saveChat = useCallback(
		async (next: ChatSettings) => {
			setError(null);
			try {
				const res = await fetch(`/api/chats/${chatId}/settings`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(next),
				});
				if (!res.ok) {
					const body = (await res.json().catch(() => ({}))) as { error?: string };
					setError(body.error ?? `settings rejected (${res.status})`);
					return;
				}
				const stored = (await res.json().catch(() => null)) as { settings?: ChatSettings } | null;
				const nextSettings = stored?.settings ?? next;
				setSession({ settings: nextSettings });
				if (chatId) {
					setSwrData(SWR_KEYS.chatSettings(chatId), { settings: nextSettings }, { persist: true });
				}
				if (typeof window !== "undefined" && chatId) {
					window.dispatchEvent(new CustomEvent(CHAT_SETTINGS_SAVED_EVENT, { detail: { chatId, settings: nextSettings } }));
				}
				onSaved?.();
			} catch {
				setError("Could not reach the server — try again.");
			}
		},
		[chatId, onSaved],
	);

	const apply = useCallback(
		(provider: string, id: string, level: ThinkingLevel | undefined) => {
			if (chatId) {
				return saveChat({ model: { provider, id }, thinkingLevel: level, ...(session?.settings?.speed !== undefined ? { speed: resolveModelSpeed(provider, id, session.settings.speed) } : {}) });
			} else {
				return save(composeSlotModel(models, "strong", provider, id, level ?? ""));
			}
		},
		[chatId, models, session, save, saveChat],
	);

	const pickModel = useCallback((m: ModelCatalogEntry) => {
		const nextLevel = populateLevel(storedLevel, m.supportedLevels);
		return apply(m.provider, m.id, nextLevel);
	}, [storedLevel, apply]);

	const pickSpeed = useCallback((speed: ChatSettings["speed"]) => {
		if (chatId) return saveChat({ ...session?.settings, ...(speed !== undefined ? { speed } : { speed: undefined }) });
		if (strong?.model) return save({ ...models, strong: { ...strong, speed } });
		return Promise.resolve();
	}, [chatId, session, strong, models, save, saveChat]);

	return {
		catalog,
		refresh,
		models,
		session,
		strong,
		effectiveId,
		effectiveProvider,
		storedLevel,
		entry,
		levels,
		effectiveLevel,
		error,
		setError,
		apply,
		pickModel,
		pickSpeed,
	};
}

export function ModelControl({ chatId, onModelChange }: { chatId?: string; onModelChange?: (model: string | undefined) => void }) {
	const [open, setOpen] = useState<"model" | "thinking" | null>(null);
	const closeMenu = useCallback(() => setOpen(null), []);
	const {
		catalog,
		refresh,
		session,
		strong,
		effectiveId,
		effectiveProvider,
		entry,
		levels,
		effectiveLevel,
		error,
		setError,
		apply,
		pickModel,
		pickSpeed,
	} = useSessionModelState({ chatId, onModelChange, onSaved: closeMenu });
	const containerRef = useRef<HTMLDivElement>(null);
	const interactions = useInteractionLayers();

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
			if (!isInputShortcutScopeEligible(containerRef.current, interactions)) return;
			setOpen("model");
			setError(null);
			refresh(); // mid-session key changes widen the menu (cache fix)
		};
		window.addEventListener("lh:kbd-open-model-picker", onOpenPicker);
		return () => window.removeEventListener("lh:kbd-open-model-picker", onOpenPicker);
	}, [refresh, interactions, setError]);

	useEffect(() => {
		const onCycleThinking = () => {
			if (!isInputShortcutScopeEligible(containerRef.current, interactions)) return;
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
		<div ref={containerRef} className="relative flex items-center gap-1.5" data-testid="model-control">
			<Hint
				label={effectiveId ? `${effectiveProvider ? `${effectiveProvider}:` : ""}${effectiveId}` : "Model selector"}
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
				className="flex items-center gap-1.5 rounded-full border bg-card/85 px-2.5 py-1 max-md:min-h-9 shadow-lg backdrop-blur transition-colors hover:border-border hover:bg-muted"
			>
				<span className="text-card-foreground">{effectiveId ? prettyModel(effectiveId) : "Model"}</span>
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
				className="flex items-center gap-1.5 rounded-full border bg-card/85 px-2.5 py-1 max-md:min-h-9 shadow-lg backdrop-blur transition-colors hover:border-border hover:bg-muted"
			>
				{/* Just the level — the button reads like the model button reads
				   the model name (owner, stats-control round 1). */}
				<span className="text-card-foreground">
					{effectiveLevel === undefined ? "Thinking" : (THINKING_LABEL[effectiveLevel] ?? effectiveLevel)}
				</span>
				<span aria-hidden className="text-xs text-muted-foreground">▾</span>
			</button>
			</Hint>

			<SpeedControl provider={effectiveProvider} modelId={effectiveId}
				value={chatId ? session?.settings?.speed : strong?.speed}
				inherited={strong?.speed} inheritLabel={chatId ? "Strong" : undefined}
				testid="stats-speed" compact onOpen={() => setOpen(null)}
				onPick={pickSpeed}
			/>

			{/* The shared dropdown body (extracted 2026-09-20): the agent
			    settings' slot selects and the setup dialog use the exact same
			    one. */}
			{open === "model" && (
				<MenuShell
					anchorRef={containerRef}
					testid="model-menu" onClose={() => { setOpen(null); return "closed"; }}
					preferredSide="up"
					menuClass="flex w-[22rem] flex-col rounded-xl border bg-card p-2 text-xs shadow-xl"
				>
					{error && <div className="mb-1.5 text-destructive">{error}</div>}
					<ModelMenuList
						models={catalog?.models}
						effectiveId={effectiveId}
						effectiveProvider={effectiveProvider}
						onPick={pickModel}
						footer={
							catalog && catalog.models.length === 0
								? "No models — add a provider key in Providers"
								: chatId
									? "This session's model"
									: "Strong tier — the default for new sessions"
						}
					/>
				</MenuShell>
			)}

			{open === "thinking" && (
				<MenuShell
					anchorRef={containerRef}
					testid="thinking-menu" onClose={() => { setOpen(null); return "closed"; }}
					preferredSide="up"
					menuClass="flex w-44 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
				>
					<ThinkingMenuList
						levels={catalog ? levels : []}
						effectiveLevel={effectiveLevel}
						onPick={(level) => apply(effectiveProvider ?? "", effectiveId ?? "", level as ThinkingLevel)}
						empty={catalog ? (effectiveId ? `${prettyModel(effectiveId)} has no thinking levels.` : "Pick a model first.") : "Loading…"}
						footer="Levels this model actually supports"
					/>
					{error && <div className="mt-1 text-destructive">{error}</div>}
				</MenuShell>
			)}
		</div>
	);
}
