import type { SurfaceBoundary } from "./plugin-surface-targets";
import type { PanelIntent } from "./right-panel-layout";

let serial = 0;

export function nativeToolPanel(boundary: SurfaceBoundary | undefined) {
	const panel = boundary?.rightPanel;
	const slot = panel?.region.querySelector<HTMLElement>("[data-right-panel-mounts]");
	if (!boundary || !panel || !slot?.isConnected || boundary.signal.aborted ||
		panel.getPageLifetime() !== boundary.signal || panel.region.parentElement !== boundary.frame) return;
	return { panel, slot };
}

/** Plan and Demo open straight into a tab. Unlike a pinned page widget,
 * these entries never have an unpin action or an alternate live mount. */
export function attachNativeToolTab(boundary: SurfaceBoundary, options: {
	title: string;
	opener: HTMLElement | null;
	close(): void;
	intent?: PanelIntent;
	restored: boolean;
}) {
	const mount = nativeToolPanel(boundary);
	if (!mount || (!options.restored && boundary.controller.getActiveModal())) return;
	const { panel, slot } = mount;
	const { title, opener, close, intent, restored } = options;
	if (restored && !intent) return;
	const id = `native-tool-tab-${++serial}`;
	const target = slot.ownerDocument.createElement("div");
	target.tabIndex = -1;
	target.dataset.rightPanelEntry = "";
	target.className = "relative flex min-h-0 min-w-0 flex-1 flex-col outline-none";
	slot.append(target);
	const entry = { id, title, root: target, opener, close };
	if (intent) panel.attachRemembered(entry, intent, !restored);
	else panel.add(entry);
	let disposed = false;
	const reveal = () => {
		if (!disposed && !boundary.signal.aborted && !boundary.controller.getActiveModal()) panel.revealEntry(id);
	};
	if (!restored) reveal();
	return { target, reveal, subscribeCapacity: panel.subscribe, available: () => panel.canPresentPin(boundary.signal), dispose() {
		if (disposed) return;
		disposed = true;
		panel.remove(id, !boundary.signal.aborted);
		target.remove();
	} };
}
