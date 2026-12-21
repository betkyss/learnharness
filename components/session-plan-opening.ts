import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { PluginSurfaceTarget } from "@/src/core";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import { useMobileViewport } from "./use-narrow-viewport";

export const NATIVE_PLAN_IDENTITY = ["native-plan"] as const;

/** A Plan cover is live-only. A saved tab is restored on desktop only, and
 * only from a real source in this exact session. */
export function useSessionPlanOpening(target: PluginSurfaceTarget | undefined, hasPlan: boolean, sourceReady: boolean) {
	const [opening, setOpening] = useState<{ target: typeof target; restored: boolean } | null>(null);
	const current = opening?.target === target ? opening : null;
	const docked = useRef(false);
	const mobile = useMobileViewport();
	const open = () => {
		const panel = findSurfaceBoundary(target)?.rightPanel;
		const tab = panel?.getSnapshot().entries.find(entry => entry.identity?.[0] === NATIVE_PLAN_IDENTITY[0]);
		if (panel && tab) { panel.revealEntry(tab.id); return; }
		setOpening(previous => previous && previous.target === target && !previous.restored ? previous : { target, restored: false });
	};
	const close = useCallback(() => {
		const panel = findSurfaceBoundary(target)?.rightPanel;
		if (panel?.getSnapshot().entries.some(entry => entry.identity?.[0] === NATIVE_PLAN_IDENTITY[0])) panel.forgetIntent(NATIVE_PLAN_IDENTITY);
		docked.current = false;
		setOpening(null);
	}, [target]);
	const onDockChange = useCallback((next: boolean) => { docked.current = next; }, []);
	useLayoutEffect(() => {
		const boundary = findSurfaceBoundary(target), panel = boundary?.rightPanel;
		if (!boundary || !panel) return;
		const restore = () => {
			if (boundary.signal.aborted || !panel.isLayoutReady()) return;
			const saved = panel.getLayout().entries.some(entry => entry.id[0] === NATIVE_PLAN_IDENTITY[0]);
			if (!hasPlan) {
				if (sourceReady) {
					if (saved) panel.forgetIntent(NATIVE_PLAN_IDENTITY);
					setOpening(previous => previous?.target === target ? null : previous);
				}
				return;
			}
			if (saved && !mobile) setOpening(previous => previous?.target === target ? previous : { target, restored: true });
		};
		const off = panel.subscribe(restore);
		restore();
		return off;
	}, [target, hasPlan, sourceReady, mobile]);
	return { open, close, isOpen: current !== null && hasPlan, isRestored: current?.restored ?? false, docked, onDockChange };
}
