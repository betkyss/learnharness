"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { PluginModelPickerProps, PluginThinkingPickerProps } from "@/src/core";
import { connectedModelEntry, useModelCatalog } from "@/components/model-catalog";
import { ModelPickerPill } from "@/components/model-picker-pill";
import { MODEL_MENU_CLASS, ModelMenuList, ThinkingMenuList } from "@/components/settings/model-menu";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { isInputShortcutScopeEligible } from "@/components/plugin-input-focus";
import { prettyModel } from "@/components/usage-format";
import { THINKING_LABEL } from "@/components/thinking-default";
import { claimPluginInputFocus } from "@/components/plugin-dictation";

export type PickerCommand = { invoke(): void };
type Extra = { onError?: (error: unknown) => void; commandRef?: RefObject<PickerCommand | null> };

/** Dismissal is scoped to this menu, not every menu in the document. */
export function usePluginMenuDismiss(open: boolean, root: RefObject<HTMLElement | null>, close: () => void) {
	const interactions = useInteractionLayers();
	useEffect(() => {
		if (!open) return;
		const pointer = (event: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== root.current || !interactions.isElementEligible(popup.rootRef.current)) return;
			const target = event.target;
			if (!(target instanceof Element)) return;
			if (root.current?.contains(target) || target.closest("[data-lh-menu]")) return;
			close();
		};
		document.addEventListener("pointerdown", pointer);
		return () => {
			document.removeEventListener("pointerdown", pointer);
		};
	}, [open, root, close, interactions]);
}

/** Async plugin callbacks belong to the menu opening that initiated them.
 * Closing/reopening while a save is in flight must not close the new menu. */
function usePickerState(onError: Extra["onError"]) {
	const [open, setOpen] = useState(false);
	const [error, setError] = useState<string>();
	const [pending, setPending] = useState(false);
	const busy = useRef(false);
	const version = useRef(0);
	const show = () => { version.current++; setError(undefined); setOpen(true); };
	const close = () => { version.current++; setOpen(false); };
	async function commit(change: () => void | Promise<void>, closeOnSuccess = true) {
		if (busy.current) return;
		const opening = version.current;
		busy.current = true;
		setPending(true);
		setError(undefined);
		try {
			await change();
			if (closeOnSuccess && opening === version.current) close();
		} catch (error) {
			if (opening === version.current) setError(error instanceof Error ? error.message : String(error));
			onError?.(error);
		} finally {
			busy.current = false;
			setPending(false);
		}
	}
	return { open, error, pending, show, close, commit };
}

export function PluginModelPicker({ value, onChange, disabled, onError, commandRef, thinking }: PluginModelPickerProps & Extra & { thinking?: PluginThinkingPickerProps }) {
	const { catalog, refresh } = useModelCatalog();
	const root = useRef<HTMLDivElement>(null);
	const { open, error, pending, show, close, commit } = usePickerState(onError);
	// A plugin controls these values independently. Only expose reasoning
	// when its callback owns this model coordinate.
	const canPickLevel = thinking && !thinking.disabled && thinking.model?.provider === value?.provider && thinking.model?.id === value?.id;
	const interactions = useInteractionLayers();
	const invoke = () => { if (!disabled && isInputShortcutScopeEligible(root.current, interactions)) { if (!open) show(); refresh(); } };
	usePluginMenuDismiss(open, root, close);
	useEffect(() => {
		if (commandRef) commandRef.current = { invoke };
		const off = root.current ? claimPluginInputFocus(root.current, { cycleModel: invoke }) : undefined;
		return () => { off?.(); if (commandRef) commandRef.current = null; };
	});
	return <div ref={root} className="relative inline-flex" data-plugin-model-picker="">
		<ModelPickerPill disabled={disabled} aria-label="Model selector" aria-expanded={open} onClick={() => { if (open) close(); else invoke(); }}>
			{value ? prettyModel(value.id) : "—"}
		</ModelPickerPill>
		{open && !disabled && <MenuShell anchorRef={root} preferredSide="up" testid="plugin-model-menu" pending={pending} onClose={() => { close(); return "closed"; }} menuClass={MODEL_MENU_CLASS}>
			{error && <div role="alert" className="text-destructive">{error}</div>}
			<ModelMenuList models={catalog?.models} providers={catalog?.providers} effectiveId={value?.id} effectiveProvider={value?.provider}
				disabled={pending} onPick={model => commit(() => onChange({ provider: model.provider, id: model.id }), !thinking)}
				reasoning={canPickLevel ? { effectiveLevel: thinking.value, onPick: (_, level) => commit(() => thinking.onChange(level), true) } : undefined} />
		</MenuShell>}
	</div>;
}

export function PluginThinkingPicker({ model, value, onChange, disabled, onError, commandRef }: PluginThinkingPickerProps & Extra) {
	const { catalog } = useModelCatalog();
	const levels = connectedModelEntry(catalog, model)?.supportedLevels ?? [];
	const root = useRef<HTMLDivElement>(null);
	const { open, error, pending, show, close, commit } = usePickerState(onError);
	const pick = (level: ThinkingLevel) => commit(() => onChange(level));
	const interactions = useInteractionLayers();
	const cycle = () => {
		if (disabled || levels.length === 0 || !isInputShortcutScopeEligible(root.current, interactions)) return;
		const next = levels[((value === undefined ? -1 : levels.indexOf(value)) + 1) % levels.length];
		if (next !== undefined) pick(next);
	};
	usePluginMenuDismiss(open, root, close);
	useEffect(() => {
		if (commandRef) commandRef.current = { invoke: cycle };
		const off = root.current ? claimPluginInputFocus(root.current, { cycleThinking: cycle }) : undefined;
		return () => { off?.(); if (commandRef) commandRef.current = null; };
	});
	return <div ref={root} className="relative inline-flex" data-plugin-thinking-picker="">
		<ModelPickerPill disabled={disabled || !model} aria-label="Thinking" aria-expanded={open} onClick={open ? close : show}>
			{value === undefined ? "—" : THINKING_LABEL[value] ?? value}
		</ModelPickerPill>
		{open && !disabled && <MenuShell anchorRef={root} preferredSide="up" testid="plugin-thinking-menu" pending={pending} onClose={() => { close(); return "closed"; }} menuClass="flex w-44 flex-col gap-0.5 rounded-xl border lh-menu-surface p-2 text-xs shadow-xl">
			<ThinkingMenuList levels={levels} effectiveLevel={value} disabled={pending} onPick={(level) => pick(level as ThinkingLevel)} empty={catalog ? "No thinking levels." : "Loading…"} />
			{error && <div role="alert" className="text-destructive">{error}</div>}
		</MenuShell>}
	</div>;
}
