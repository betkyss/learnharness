"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EllipsisIcon, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MenuShell } from "./menu-shell";
import { useInteractionLayers } from "./interaction-layers";
import { rootRem } from "./question-layout";
import { fitRightPanelTabs, NATIVE_SIDE_PANEL, rightPanelTabChrome, type RightPanelEntry, type RightPanelState } from "./right-panel-state";

const labelForClose = (entry: RightPanelEntry) => entry.id === NATIVE_SIDE_PANEL ? "Close side conversation" : `Close ${entry.title}`;
const gapStyle = { gap: `${rightPanelTabChrome.gap}rem` };
const moreSize = `${rightPanelTabChrome.more}rem`;
const initialLayout = { available: Infinity, rem: 16 };

/** The active tab never overflows. Other entries retain their original order
 * and mounted content; the More menu is just another way to select one. */
export function RightPanelTabs({ state, entries, active }: { state: RightPanelState; entries: readonly RightPanelEntry[]; active: string | null }) {
	const interaction = useInteractionLayers();
	const strip = useRef<HTMLDivElement>(null);
	const more = useRef<HTMLButtonElement>(null);
	const [menuOpen, setMenuOpen] = useState(false);
	const [layout, setLayout] = useState(initialLayout);
	const last = useRef(layout);
	const ids = useMemo(() => entries.map(entry => entry.id), [entries]);
	const fit = fitRightPanelTabs(ids, active, layout.available, layout.rem);
	useLayoutEffect(() => {
		const element = strip.current;
		if (!element) return;
		let live = true;
		const measure = () => {
			if (!live) return;
			const available = element.getBoundingClientRect().width;
			if (!(available > 0)) return; // no measurable layout yet
			const rem = rootRem(element.ownerDocument);
			const old = last.current;
			if (old.available === available && old.rem === rem) return;
			const before = fitRightPanelTabs(ids, active, old.available, old.rem);
			const after = fitRightPanelTabs(ids, active, available, rem);
			if (before.hidden.length !== after.hidden.length) {
				const focused = element.ownerDocument.activeElement;
				const focusedId = focused?.closest<HTMLElement>("[data-right-panel-tab-slot]")?.dataset.rightPanelTabSlot;
				const menu = interaction.getSnapshot().some(layer => layer.anchorRef?.current === more.current && !!more.current);
				if ((focusedId && !after.visible.has(focusedId)) || menu || (focused === more.current && !after.hidden.length)) state.retireHeaderFocus();
			}
			last.current = { available, rem };
			setLayout(last.current);
		};
		measure();
		const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
		observer?.observe(element);
		window.addEventListener("resize", measure);
		return () => { live = false; observer?.disconnect(); window.removeEventListener("resize", measure); };
	}, [state, interaction, ids, active]);
	useLayoutEffect(() => { state.completeTabFocus(); });
	useEffect(() => { if (!fit.hidden.length) setMenuOpen(false); }, [fit.hidden.length]);
	useEffect(() => {
		const trigger = more.current;
		if (!menuOpen || !trigger) return;
		const dismiss = (event: PointerEvent) => {
			// Match the site-owned overflow dismissal policy, but resolve its
			// exact panel origin rather than a newer unrelated main cover.
			const popup = interaction.getTopLayerFor(trigger);
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== trigger || !interaction.isElementEligible(popup.rootRef.current)) return;
			const target = event.target as Node;
			if (!trigger.contains(target) && !popup.rootRef.current?.contains(target)) interaction.requestClose(popup.id, "outside");
		};
		const doc = trigger.ownerDocument;
		doc.addEventListener("pointerdown", dismiss);
		return () => doc.removeEventListener("pointerdown", dismiss);
	}, [menuOpen, interaction]);
	return <div ref={strip} data-right-panel-tab-strip="" className="flex min-w-0 flex-1 items-center" style={gapStyle}>
		<div role="tablist" aria-label="Right panel tabs" className="flex min-w-0 flex-1 items-center overflow-clip" style={gapStyle}>
			{entries.map((entry, index) => {
				const selected = active === entry.id;
				return <div key={entry.id} role="presentation" hidden={!fit.visible.has(entry.id)} data-right-panel-tab-slot={entry.id}
					className={`flex h-7 max-w-40 items-center overflow-hidden border-b-2 transition-colors ${selected ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground"}`}
					style={{ minWidth: selected ? fit.activeMin : fit.inactiveMin }}>
					<button id={`${state.region.id}-tab-${entry.id}`} role="tab" aria-selected={selected} aria-controls={entry.root.id}
						aria-keyshortcuts={entry.focusContent ? "ArrowDown" : undefined} data-right-panel-tab={entry.id} tabIndex={selected ? 0 : -1} type="button" title={entry.title}
						className="flex h-full min-w-0 flex-auto items-center rounded-sm px-1.5 text-xs leading-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
						onClick={() => state.select(entry.id)} onKeyDown={event => {
							if (selected && event.key === "ArrowDown" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && entry.focusContent?.()) {
								event.preventDefault(); event.stopPropagation();
								return;
							}
							// Modified arrows belong to the app's shortcuts.
							if (event.altKey || event.ctrlKey || event.metaKey) return;
							const count = entries.length;
							const next = event.key === "ArrowLeft" ? (index + count - 1) % count : event.key === "ArrowRight" ? (index + 1) % count : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : -1;
							if (next < 0) return;
							event.preventDefault(); event.stopPropagation(); state.select(entries[next]!.id, true);
						}}><span className="min-w-0 truncate">{entry.title}</span></button>
					{selected && <button type="button" aria-label={labelForClose(entry)} title="Close" data-right-panel-tab-close={entry.id}
						className="flex size-6 max-w-full shrink-0 items-center justify-center rounded-sm hover:bg-muted-foreground/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
						onClick={entry.close}><X className="size-3.5" aria-hidden="true" /></button>}
				</div>;
			})}
		</div>
		{fit.hidden.length > 0 && <>
			<Button ref={more} type="button" size="icon-xs" variant="ghost" data-right-panel-more="" aria-label="More right panel tabs" title="More right panel tabs"
				style={{ width: moreSize, height: moreSize }} aria-haspopup="menu" aria-expanded={menuOpen}
				onClick={() => setMenuOpen(open => !open)}><EllipsisIcon className="size-4" aria-hidden="true" /></Button>
			{menuOpen && <MenuShell anchorRef={more} preferredSide="down" align="right" testid="right-panel-more-menu" menuClass="lh-no-drag w-64 rounded-xl border border-border bg-popover p-1 shadow-lg"
				onClose={reason => { setMenuOpen(false); if (reason === "escape") more.current?.focus(); return "closed"; }}>
				<div role="menu" aria-label="More right panel tabs">
					{entries.filter(entry => !fit.visible.has(entry.id)).map(entry => <button key={entry.id} type="button" role="menuitem" title={entry.title}
						className="flex w-full min-w-0 items-center rounded-md px-2 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						onClick={() => { setMenuOpen(false); state.select(entry.id, true); }}><span className="min-w-0 truncate">{entry.title}</span></button>)}
				</div>
			</MenuShell>}
		</>}
	</div>;
}
