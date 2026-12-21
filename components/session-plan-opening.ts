import { useCallback, useLayoutEffect, useState } from "react";
import type { PluginSurfaceTarget } from "@/src/core";
import { findSurfaceBoundary } from "./plugin-surface-targets";

export const NATIVE_PLAN_IDENTITY = ["native-plan"] as const;

/** Plan is a transient cover. Never revive it from a saved desktop tab. */
export function useSessionPlanOpening(target: PluginSurfaceTarget | undefined, hasPlan: boolean) {
	const [opening, setOpening] = useState<typeof target | null>(null);
	const close = useCallback(() => setOpening(null), []);
	useLayoutEffect(() => {
		const boundary = findSurfaceBoundary(target), panel = boundary?.rightPanel;
		if (!boundary || !panel) return;
		const removeLegacyTab = () => {
			if (boundary.signal.aborted || !panel.isLayoutReady()) return;
			if (panel.getLayout().entries.some(entry => entry.id[0] === NATIVE_PLAN_IDENTITY[0])) {
				panel.forgetIntent(NATIVE_PLAN_IDENTITY);
			}
		};
		const off = panel.subscribe(removeLegacyTab);
		removeLegacyTab();
		return off;
	}, [target]);
	return { open: () => setOpening(target), close, isOpen: opening === target && hasPlan };
}
