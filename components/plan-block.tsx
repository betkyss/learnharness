"use client";

import { memo, useCallback, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { MaximizeIcon, MinusIcon, PlusIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { fitGraphView, fitZoomFor, pinchedGraphView, zoomedGraphView, type Viewport } from "@/components/pan-zoom";
import {
	blockLayout,
	chartMeasure,
	edgePathD,
	HEAD_H,
	HEAD_W,
	NODE_W_MIN,
	STROKE_W,
	type LabelMeasure,
	type LayoutNode,
	type PlanLayout,
} from "@/components/plan-layout";
import type { PlanBlockData, PlanNodeStatus, PlanTree, PluginSurfaceTarget, SerializedPlanStatuses } from "@/src/core";
import { derivedNodeStatus, derivePlanStatuses, mergePlanStatuses } from "@/src/core";
import { Hint } from "@/components/ui/hint";
import { useAppearance } from "@/components/settings/appearance";
import { InteractionLayerOwner } from "./interaction-layers";
import { PageSurfaceFrame, usePageSurfaceLayer } from "./page-surface-frame";
import { findSurfaceBoundary } from "./plugin-surface-targets";

/**
 * PLAN BLOCKS — the plan lives in the chat (wave 4): persisted
 * `data-plan-block` parts render as DAG blocks in the transcript flow, and
 * the right sidebar is retired.
 *
 * - kind "full": the whole DAG, BORDERLESS — no wrapping chrome, the SVG
 *   scales to the full column width (viewBox = layout extent + GRAPH_PAD,
 *   so strokes/glow never clip), natural height, labels capped at the
 *   chat's reading size (textCap: fills the column, never oversizes text).
 * - Clicking opens the full plan over the chat below the drag bar. This is the LIVE
 *   plan: the latest tree from the transcript with statuses
 *   derived at click time (contracts/plan.ts derivePlanStatuses). Blocks
 *   are frozen snapshots rendered exactly as carried (never re-derived);
 *   the popup is the live view (user decision, 2026-09).
 *
 * Hand-built SVG everywhere (user decision): placement runs on dagre
 * (mermaid's engine) in components/plan-layout.ts; the skin is ours — no
 * coupling to the graph stream's internals. Box sizes come from the real
 * label text measured in the real font (usePlanLayout below, #671). Pan/zoom
 * in the popup is harvested from the retired tree panel's graph (fit-floor
 * semantics: fully zoomed out IS the fit; panning locks at the floor).
 */

// ─── Measuring the labels (#671) ──────────────────────────────────────────────

/** The label type every plan view draws its titles in. Width-relevant
 *  classes only (size + weight) — the probe measures with exactly these.
 *  font-medium is the HEAVIEST weight any status draws (the current node,
 *  TEXT.current below), so every box fits its text at any status and the
 *  layout never shifts when the current step moves (owner, #671 design). */
const LABEL_TYPE = "text-xs";
const PROBE_TYPE = `${LABEL_TYPE} font-medium`;
/** A fixed sample for size/visibility changes. It cannot represent every
 *  title's glyphs: font settings and completed font loads also invalidate
 *  measurement, even when this sample keeps exactly the same dimensions. */
const SENTINEL_TEXT = "Hamburgefonstiv 0123 漢字";

/** The hidden probe a diagram carries in a fixed-size sibling SVG. It
 *  inherits the same reading font (including subtree --font-prose overrides)
 *  without inheriting the diagram's changing viewBox scale:
 *  - sentinel: fixed text the ResizeObserver watches;
 *  - measurer: SVG <text> whose width answers `width(line)`;
 *  - breaker: HTML block where the browser's own line breaker lays out each
 *    title, answering `lines(title)`. */
interface PlanProbe {
	sentinel: RefObject<SVGTextElement | null>;
	measurer: RefObject<SVGTextElement | null>;
	breaker: RefObject<HTMLDivElement | null>;
}

/** Keep this outside the drawing's viewBox and any pan/zoom transform.
 * It shares the reading-font cascade and display:none ancestors. */
export function PlanLayoutProbe({ probe }: { probe: PlanProbe }) {
	return (
		<svg aria-hidden="true" visibility="hidden" data-plan-probe="" width={1} height={1}
			className="pointer-events-none absolute top-0 left-0 overflow-hidden"
			style={{ fontFamily: "var(--font-prose)" }}
		>
			<text ref={probe.sentinel} className={PROBE_TYPE}>{SENTINEL_TEXT}</text>
			<text ref={probe.measurer} className={PROBE_TYPE} />
			<foreignObject width={1} height={1} overflow="visible">
				<div
					ref={probe.breaker}
					className={PROBE_TYPE}
					style={{ width: "max-content", whiteSpace: "normal", overflowWrap: "normal", wordBreak: "normal", hyphens: "none" }}
				/>
			</foreignObject>
		</svg>
	);
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const HANGUL = /\p{Script=Hangul}/u;

/** The lines the browser itself broke `title` into, read back from where
 *  each grapheme landed: a grapheme on a new row starts a new line. The
 *  breaker never splits words or hyphenates (CSS on the element), so this
 *  is the browser's word-level line breaking, every script's rules
 *  included. */
function browserLines(box: HTMLDivElement, title: string, maxWidth: number): string[] {
	box.style.maxWidth = `${maxWidth}px`;
	// Korean separates words with spaces, but browsers break Hangul between
	// any two syllables by default; keep-all keeps its words whole. Chinese
	// and Japanese have no spaces and break between characters by their own
	// rules, so they keep the default.
	box.style.wordBreak = HANGUL.test(title) ? "keep-all" : "normal";
	box.textContent = title;
	const text = box.firstChild;
	if (!text) return [""];
	const range = box.ownerDocument.createRange();
	// Most titles fit on a single row. Ask for the whole title before
	// paying for one Range geometry read per grapheme on wrapped titles.
	range.selectNodeContents(text);
	const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0);
	if (rects.every(rect => rect.top === rects[0]?.top)) return [title.trim()];
	const lines: string[] = [];
	let line = "";
	let top: number | null = null;
	for (const { segment, index } of graphemes.segment(title)) {
		range.setStart(text, index);
		range.setEnd(text, index + segment.length);
		const rect = [...range.getClientRects()].find((r) => r.width > 0);
		if (rect && top !== null && Math.abs(rect.top - top) > rect.height / 2) {
			lines.push(line.trim());
			line = "";
		}
		if (rect) top = rect.top;
		line += segment;
	}
	lines.push(line.trim());
	const kept = lines.filter((l) => l !== "");
	return kept.length > 0 ? kept : [""];
}

/** The real-font measure: the breaker answers line breaks, the SVG
 *  measurer answers widths (PROBE_TYPE on both). Answers are cached per
 *  measure — a new measure is made whenever the font may have changed. */
function probeMeasure(el: SVGTextElement, box: HTMLDivElement): LabelMeasure {
	const widths = new Map<string, number>();
	const breaks = new Map<string, string[]>();
	return {
		fontSize: parseFloat(getComputedStyle(el).fontSize),
		width(text) {
			let w = widths.get(text);
			if (w === undefined) {
				el.textContent = text;
				w = el.getComputedTextLength();
				widths.set(text, w);
			}
			return w;
		},
		lines(title, maxWidth) {
			const key = `${maxWidth}\n${title}`;
			let lines = breaks.get(key);
			if (lines === undefined) {
				lines = browserLines(box, title, maxWidth);
				breaks.set(key, lines);
			}
			return lines;
		},
	};
}

/** Stable empties for "no plan yet" (the layout keys on identity). */
const NO_NODES: readonly LayoutNode[] = [];
const NO_EDGES: ReadonlyArray<{ from: string; to: string }> = [];
const EMPTY_LAYOUT = blockLayout(NO_NODES, NO_EDGES, chartMeasure);

/**
 * One plan's layout, measured in the real font (null plan = empty layout).
 * Pass the result to the PlanDiagram that draws this plan.
 *
 * - Server render and the first client render lay out with `chartMeasure`
 *   (the Source Sans estimate), so the server HTML and hydration agree.
 * - Right after mount (layout effect, before paint) the real labels are
 *   measured and the layout is replaced.
 * - Reading-font changes and completed font loads invalidate measurement
 *   directly: a font can change a title without changing the sentinel.
 *   Appearance applies its font variables in an insertion effect, before
 *   the layout effect measures the labels. The client-only popup skips the
 *   estimate entirely and renders its first diagram once measured.
 * - A ResizeObserver covers changes to the sentinel's actual font metrics
 *   and hidden-to-visible transitions. The sentinel is never rewritten and
 *   its SVG is not scaled by the diagram's viewBox, so measuring and width
 *   drags don't retrigger it.
 *
 * Does NOT measure while the diagram has no layout box (an ancestor with
 * display:none reads 0 widths); the chart layout stays until it shows.
 */
export function usePlanLayout(
	plan: { nodes: readonly LayoutNode[]; edges: ReadonlyArray<{ from: string; to: string }> } | null,
	estimate = true,
) {
	// Canonical reads can recreate the same plan, and status changes do not
	// move its boxes. Key the chart and real-font probe on ordered geometry
	// inputs, not the identities of the record's arrays or view objects.
	const geometryKey = plan?.nodes.length ? JSON.stringify([
		plan.nodes.map(({ id, title }) => ({ id, title })),
		plan.edges.map(({ from, to }) => ({ from, to })),
	]) : "";
	const [nodes, edges] = useMemo((): readonly [readonly LayoutNode[], ReadonlyArray<{ from: string; to: string }>] => (
		geometryKey ? JSON.parse(geometryKey) : [NO_NODES, NO_EDGES]
	), [geometryKey]);
	const { appearance: { fontFamily } } = useAppearance();
	const sentinel = useRef<SVGTextElement>(null);
	const measurer = useRef<SVGTextElement>(null);
	const breaker = useRef<HTMLDivElement>(null);
	const chart = useMemo(() => estimate && nodes.length ? blockLayout(nodes, edges, chartMeasure) : EMPTY_LAYOUT,
		[nodes, edges, estimate]);
	const [measured, setMeasured] = useState<{ nodes: typeof nodes; edges: typeof edges; layout: PlanLayout } | null>(null);
	useLayoutEffect(() => {
		const watch = sentinel.current;
		const el = measurer.current;
		const box = breaker.current;
		if (nodes.length === 0 || !watch || !el || !box || typeof el.getComputedTextLength !== "function") return;
		let seen: DOMRect | undefined;
		const measure = () => {
			if (watch.getComputedTextLength() === 0) return; // not rendered yet
			seen = watch.getBBox();
			setMeasured({ nodes, edges, layout: blockLayout(nodes, edges, probeMeasure(el, box)) });
		};
		measure();
		const fonts = watch.ownerDocument.fonts;
		// A loaded subset may affect only glyphs absent from SENTINEL_TEXT.
		// Coalesce ready and completion events, without doing work for an
		// already-resolved ready promise on every mount or geometry change.
		let active = true;
		let queued = false;
		const fontsSettled = () => {
			if (!active || queued) return;
			queued = true;
			queueMicrotask(() => {
				queued = false;
				if (active) flushSync(measure);
			});
		};
		fonts?.addEventListener("loadingdone", fontsSettled);
		fonts?.addEventListener("loadingerror", fontsSettled);
		if (fonts?.status === "loading") void fonts.ready.then(fontsSettled);
		let observer: ResizeObserver | undefined;
		if (typeof ResizeObserver !== "undefined") {
			seen ??= watch.getBBox();
			observer = new ResizeObserver(() => {
				const now = watch.getBBox();
				if (now.width === seen?.width && now.height === seen?.height) return;
				seen = now;
				flushSync(measure);
			});
			observer.observe(watch);
		}
		return () => {
			active = false;
			fonts?.removeEventListener("loadingdone", fontsSettled);
			fonts?.removeEventListener("loadingerror", fontsSettled);
			observer?.disconnect();
		};
	}, [nodes, edges, fontFamily]);
	const current = measured?.nodes === nodes && measured.edges === edges ? measured.layout : null;
	const probe: PlanProbe = { sentinel, measurer, breaker };
	return { layout: current ?? chart, measured: current !== null || nodes.length === 0, probe };
}

/** SVG-unit padding around the layout extent: strokes are centered on the
 *  geometry (half bleeds outside the extent) and the glow halo reaches −4 —
 *  without this pad the outermost node borders clip at the svg edge. */
export const GRAPH_PAD = 8;
/** The current node's yellow glow: a fill blurred so it bleeds over the
 *  node's edges (owner). A Gaussian's visible spread is ≈3σ, so the glow
 *  reaches GLOW_MARGIN + 3·GLOW_BLUR past the node — any surface that
 *  shows the glow must pad its viewBox by GLOW_REACH or the blur clips
 *  at the frame edge (owner: extend the container padding to fit it). */
export const GLOW_MARGIN = 8;
export const GLOW_BLUR = 5;
export const GLOW_REACH = GLOW_MARGIN + 3 * GLOW_BLUR;

// ─── The owner's arrowhead (plan-graph round 5) ──────────────────────────────

/** Baked from arrowhead_1.svg (the CM/MJX long-arrow head), transform chain
 *  collapsed: viewBox 0 0 50.2 104, tip at (50.2, 52), notch mouth at
 *  x 27.2 with a 9.6-tall opening — at full height 104 the tail opening
 *  is ≈10, per the owner's spec. Solid strong-ink fill, no padding. */
export const ARROW_HEAD = "M48,55.2C49.4,54.6 50.2,53.4 50.2,52C50.2,50.6 49.4,49.4 48,48.8C38.2,45.6 29.2,38.8 21,28.4C15.2,21.4 11.4,13.2 9.6,3.8C9,1.2 7.4,0 4.8,0C1.6,0 0,1.6 0,5L0.2,5.6C3.6,23 12.6,36.8 27.2,47.2L27.2,56.8C12.6,67.2 3.6,81 0.2,98.4L0,99C0,102.4 1.6,104 4.8,104C7.4,104 9,102.8 9.6,100.2C11.4,90.8 15.2,82.6 21,75.6C29.2,65.2 38.2,58.4 48,55.2Z";

// ─── Status styling (the retired panel's color language, unchanged) ──────────

// The simple look (owner, plan-graph round 4): rectangular boxes,
// outlines/arrows/text in the strong line ink (white in dark, the
// foreground in light); no fill on visited, today's gray look on upcoming,
// and the current node carries a faint yellow glow (a blurred yellow fill
// bleeding over the edges). The IN-CHAT block is monochrome instead — no
// status language; the popup/window show the progression.
const BOX: Record<PlanNodeStatus, string> = {
	// 50%-opacity app background instead of true transparency: a routed
	// edge passing behind the box composites UNDER the fill — dimmed to
	// half, not shown straight through (owner, round 9).
	visited: "fill-background/50 stroke-line-strong",
	current: "fill-background/50 stroke-line-strong",
	// The grayed-out not-yet-visited look stays as-is (owner).
	upcoming: "fill-card stroke-muted-foreground",
};
// Every label's size + weight must stay within PROBE_TYPE (the probe
// measures the heaviest of them), or boxes stop fitting their text.
const TEXT: Record<PlanNodeStatus, string> = {
	visited: `fill-line-strong ${LABEL_TYPE}`,
	current: `fill-line-strong ${LABEL_TYPE} font-medium`,
	upcoming: `fill-muted-foreground/80 ${LABEL_TYPE}`,
};
// The in-chat block speaks the dock language now (owner, plan-hug
// round 2026-10-07): boxes in the lighter background variant like
// the composer/dock shells — but the outlines STAY the strong line ink,
// white in dark (owner follow-up: the gray fill is good, white box edges).
const MONO_BOX = "fill-card stroke-line-strong";
const MONO_TEXT = `fill-foreground ${LABEL_TYPE}`;

/** The diagram itself: positioned nodes + bezier edges, drawn from the
 *  layout usePlanLayout hands it (`plan`) — every input is data, so SSR
 *  render tests pin the whole thing. The root sets font-family
 *  var(--font-prose): node titles render in the READING font, not the mono
 *  UI font (owner, 2026-09-26) — and the runtime var rides the Appearance
 *  reading-font override (the utility can't: @theme inline bakes literals —
 *  the --font-title trap). Its hidden sibling probe uses the same token. */
export function PlanDiagram({
	layout,
	nodes,
	edges,
	statusOf,
	glowId,
	markerId,
	viewBoxOverride,
	pad: padUnits,
	textCap,
	naturalSize,
	monochrome,
	fill,
	nodeLink,
	onNodeClick,
}: {
	/** usePlanLayout's result for these same nodes + edges. */
	layout: PlanLayout;
	nodes: readonly LayoutNode[];
	edges: ReadonlyArray<{ from: string; to: string }>;
	statusOf: (id: string) => PlanNodeStatus;
	glowId?: string | null;
	markerId: string;
	/** A windowed viewBox (the plan window) instead of the full extent. */
	viewBoxOverride?: string;
	/** Pads the viewBox by this many svg units so centered strokes and the
	 *  glow halo never clip at the extent edges (full-extent renders only). */
	pad?: number;
	/** The largest on-screen label size (px): the diagram fills its column
	 *  but never scales labels past this. Callers pass the chat's reading
	 *  size (Appearance proseFontSize), so plan text never outgrows prose. */
	textCap?: number;
	/** Renders at the viewBox width in px (1 svg unit = 1 px at zoom 1) —
	 *  the popup's transform math depends on it; w-full inside the popup's
	 *  shrink-to-fit wrapper resolved to the popup width and broke fit. */
	naturalSize?: boolean;
	/** The in-chat block's mode: every node in the strong line ink (stroke
	 *  and text, no glow) — statuses never show in the transcript (owner). */
	monochrome?: boolean;
	/** Meet-fits the diagram inside a fixed box (h-full w-full — the svg's
	 *  default preserveAspectRatio centers + contains the viewBox): the
	 *  dock band's marginalia mode, where the diagram must fit BOTH the
	 *  flank's width and the band's height rather than run width-first. */
	fill?: boolean;
	/** Only the live popup provides navigation; frozen plan blocks stay diagrams. */
	nodeLink?: (id: string) => { href: string; label: string } | undefined;
	onNodeClick?: (href: string, event: React.MouseEvent<Element>) => void;
}) {
	// Pad only the full-extent render — the plan window's override viewBox is
	// a deliberate viewport crop, and the popup keeps its own fit margins.
	const pad = viewBoxOverride ? 0 : (padUnits ?? 0);
	const w = Math.max(layout.width, 1);
	const h = Math.max(layout.height, 1);
	const vbW = w + 2 * pad;
	const vbH = h + 2 * pad;
	// The origin rides the ink extent (owner, 2026-10-10): an arrow
	// bulging past zero shifts the viewBox with it instead of clipping.
	// Zero-origin plans (the ordinary case) render exactly as before.
	const ox = viewBoxOverride ? 0 : (layout.originX ?? 0);
	const oy = viewBoxOverride ? 0 : (layout.originY ?? 0);
	return (
		<svg
			viewBox={viewBoxOverride ?? `${ox - pad} ${oy - pad} ${vbW} ${vbH}`}
			className={`block ${fill ? "h-full w-full" : `h-auto${naturalSize ? "" : " w-full"}`}${textCap ? " mx-auto" : ""}`}
			style={{
				// The READING font (owner, 2026-09-26) — the same runtime token
				// consumed by font-prose, so Appearance changes reach SVG text.
				fontFamily: "var(--font-prose)",
				...(textCap
					? { maxWidth: `${Math.round(((vbW * textCap) / layout.fontSize) * 100) / 100}px` }
					: naturalSize
						? { width: `${vbW}px` }
						: {}),
			}}
			role={nodeLink ? "group" : "img"}
			aria-label="Plan diagram"
		>
			<defs>
				<marker
					id={markerId}
					viewBox="0 0 50.2 104"
					refX={27.2}
					refY={52}
					markerWidth={HEAD_W}
					markerHeight={HEAD_H}
					markerUnits="userSpaceOnUse"
					orient="auto"
				>
					{/* The owner's arrowhead. The mouth (x 27.2) sits at refX so the
					    line ends AT the notch — the tip beyond it is solid fill. */}
					<path d={ARROW_HEAD} className="fill-line-strong" />
				</marker>
				{/* Same head, grayed — arrows into not-yet-visited nodes are
				    grayed out like the nodes themselves (owner, round 6). */}
				<marker
					id={`${markerId}-dim`}
					viewBox="0 0 50.2 104"
					refX={27.2}
					refY={52}
					markerWidth={HEAD_W}
					markerHeight={HEAD_H}
					markerUnits="userSpaceOnUse"
					orient="auto"
				>
					<path d={ARROW_HEAD} className="fill-border" />
				</marker>
				{/* The current node's highlight: a faint yellow fill BLURRED so it
				    bleeds out over the node's edges (owner). Generous filter region
				    so the blur never clips at its own bounds. */}
				<filter id={`${markerId}-glow`} x="-60%" y="-60%" width="220%" height="220%">
					<feGaussianBlur stdDeviation={GLOW_BLUR} />
				</filter>
			</defs>
			{edges.map((e) => {
				// Dagre's route for this edge: border-intersected waypoints —
				// the line leaves/enters nodes on whatever side dagre chose
				// (mermaid's drawing, owner round 11). Unroutable edges
				// (dangling endpoints) draw nothing.
				const pts = layout.edgePts.get(`${e.from}->${e.to}`);
				if (!pts) return null;
				// The target's box — drives the docking gap + entry-angle clamp.
				const tx = layout.x.get(e.to);
				const ty = layout.y.get(e.to);
				const target =
					tx !== undefined && ty !== undefined
						? { x: tx, y: ty, w: layout.nodeW.get(e.to) ?? NODE_W_MIN, h: layout.nodeH.get(e.to) ?? 0 }
						: undefined;
				// An arrow is white only when BOTH its ends are white (owner,
				// 2026-09-26): origin AND terminal covered — a gray box's outgoing
				// arrows stay gray even when they point into covered territory
				// (supersedes round 6's target-only rule); the in-chat block
				// stays all-white.
				const dim =
					!monochrome &&
					(statusOf(e.from) === "upcoming" || statusOf(e.to) === "upcoming");
				return (
					<path
						key={`${e.from}->${e.to}`}
						d={edgePathD(pts, target)}
						className={dim ? "fill-none stroke-border" : "fill-none stroke-line-strong"}
						strokeWidth={STROKE_W}
						markerEnd={`url(#${markerId}${dim ? "-dim" : ""})`}
					/>
				);
			})}
			{nodes.map((n) => {
				const status = statusOf(n.id);
				const glow = n.id === glowId && !monochrome;
				const lines = layout.lines.get(n.id) ?? [n.title];
				// The box hugs its measured, wrapped lines; text centers in it
				// both ways — each line's middle sits on its own row's middle
				// (dominant-baseline central), so no font-specific baseline
				// offset is needed.
				const h = layout.nodeH.get(n.id) ?? 0;
				const w = layout.nodeW.get(n.id) ?? NODE_W_MIN;
				const y0 = (h - lines.length * layout.lineH) / 2 + layout.lineH / 2;
				const link = nodeLink?.(n.id);
				const node = (
					<g
						key={n.id}
						transform={`translate(${layout.x.get(n.id) ?? 0}, ${layout.y.get(n.id) ?? 0})`}
						data-testid={`plan-node-${n.id}`}
						data-status={status}
					>
						<title>{`${n.title}: ${status}`}</title>
						{/* Rectangular — no corner rounding (owner). */}
						<rect
							width={w}
							height={h}
							className={cn(monochrome ? MONO_BOX : BOX[status], link && "transition-colors group-hover/plan-node:fill-accent group-focus-visible/plan-node:stroke-ring group-focus-visible/plan-node:stroke-2")}
							strokeWidth={STROKE_W}
						/>
						{glow && (
							// The current node's highlight: faint yellow, blurred so it
							// bleeds over the edges — static, no pulse (owner, round 6).
							// Paints ABOVE the box fill (owner, round 10): the round-9
							// background fill no longer dims the glow inside the box,
							// while edges behind the box still dim under that fill.
							<rect
								x={-GLOW_MARGIN}
								y={-GLOW_MARGIN}
								width={w + 2 * GLOW_MARGIN}
								height={h + 2 * GLOW_MARGIN}
								className="fill-warning/25"
								filter={`url(#${markerId}-glow)`}
							/>
						)}
						{lines.map((line, i) => (
							<text
								key={i}
								x={w / 2}
								y={y0 + i * layout.lineH}
								textAnchor="middle"
								dominantBaseline="central"
								className={monochrome ? MONO_TEXT : TEXT[status]}
							>
								{line}
							</text>
						))}
					</g>
				);
				return link ? <a key={n.id} href={link.href} aria-label={`${n.title}: ${link.label}`} className="group/plan-node cursor-pointer"
					onClick={event => onNodeClick?.(link.href, event)}>{node}</a> : node;
			})}
		</svg>
	);
}

// ─── The transcript block ─────────────────────────────────────────────────────

/**
 * A persisted plan-block part, rendered as carried (snapshot statuses,
 * never re-derived): borderless and column-filling, it opens the live plan
 * popup. Full-only by design since the 2026-09-11 pivot (the neighborhood
 * fragments are retired — position derives live in the popup and the
 * future DAG window).
 */
export function PlanBlock({ data, onOpen }: { data: PlanBlockData; onOpen: () => void }) {
	const markerId = useId().replace(/[^a-zA-Z0-9-]/g, "");
	const statusMap = useMemo(() => new Map(data.nodes.map((n) => [n.id, n.status] as const)), [data]);
	const statusOf = (id: string): PlanNodeStatus => statusMap.get(id) ?? "upcoming";
	const plan = usePlanLayout(data);
	const { appearance } = useAppearance();
	return (
		<Hint label="Open the full plan" side="bottom">
<button
			type="button"
			data-testid="plan-block-full"
			aria-label="Open the full plan"
			onClick={onOpen}
			className="block w-full text-left"
		>
			{/* pad keeps centered strokes + the glow halo inside the frame; the
		    cap keeps node text at or below chat prose size while still filling
		    the column when it can (owner, plan-graph refinement round 1). */}
		<PlanDiagram
			layout={plan.layout}
			nodes={data.nodes}
			edges={data.edges}
			statusOf={statusOf}
			markerId={markerId}
			pad={GRAPH_PAD}
			textCap={appearance.proseFontSize}
			monochrome
		/>
		<PlanLayoutProbe probe={plan.probe} />
		</button>
</Hint>
	);
}

// ─── The live plan popup ──────────────────────────────────────────────────────

/** Minimal structural message slice (same trick as phases.ts). */
export interface PopupMessage {
	parts: ReadonlyArray<{ type: string; state?: string; input?: unknown; output?: unknown }>;
}

/** The latest plan tree in the transcript (latest tool-plan_ output). */
export function latestTree(messages: readonly PopupMessage[]): PlanTree | null {
	for (let m = messages.length - 1; m >= 0; m--) {
		const parts = messages[m]?.parts;
		if (!parts) continue;
		for (let p = parts.length - 1; p >= 0; p--) {
			const part = parts[p]!;
			if (!part.type.startsWith("tool-plan_") || part.state !== "output-available") continue;
			const output = part.output as { tree?: PlanTree } | undefined;
			if (output?.tree && Array.isArray(output.tree.nodes)) return output.tree;
		}
	}
	return null;
}

/** The popup shows the glow, so its frame pads by the glow's reach —
 *  the in-chat block (monochrome, no glow) stays tight at GRAPH_PAD. */
const POPUP_PAD = GLOW_REACH;

// The pan/zoom math now lives in components/pan-zoom.ts (shared with the
// mermaid focus overlay since the session-overlay wave, 2026-09-19) — same
// fit-floor semantics: fully zoomed out IS the fit, panning locks at the
// floor, zoom ceiling 4× for reading node titles closely.

/**
 * The full plan, live: latest tree + statuses derived at click time. Esc
 * or the X closes it; drag pans, wheel zooms to the cursor,
 * the zoom floor is the fit (panning locks at it — nothing to move).
 *
 * SESSION-SCOPED since the chrome-melt wave (2026-09-19): it mounts
 * ABSOLUTE inside the chat page's session-area div (chat.tsx) — below the
 * 60px drag bar, right of the sidebar — instead of a fixed inset-0 overlay.
 * The top bar stays sharp and draggable, and the X can never land in drag
 * territory.
 */
interface PlanPopupProps {
	messages: readonly PopupMessage[];
	tree?: PlanTree | null;
	baseStatuses?: SerializedPlanStatuses | null;
	nodeLink?: (id: string) => { href: string; label: string } | undefined;
	onFollowNode?: (href: string) => void;
	onClose: () => void;
}

/** Render above this session, without mounting or changing any panel tab. */
export function SessionPlanPopup({ pageTarget, ...props }: PlanPopupProps & { pageTarget: PluginSurfaceTarget }) {
	const getMount = useCallback(() => {
		const host = findSurfaceBoundary(pageTarget)?.stack?.querySelector<HTMLElement>("[data-session-surface-mounts]");
		return host?.isConnected ? host : null;
	}, [pageTarget]);
	const subscribe = useCallback((retire: () => void) => {
		const signal = findSurfaceBoundary(pageTarget)?.signal;
		signal?.addEventListener("abort", retire, { once: true });
		return () => signal?.removeEventListener("abort", retire);
	}, [pageTarget]);
	// The target already identifies a committed session. Read the host in
	// the opening render instead of mounting the portal in a second commit.
	const mount = useSyncExternalStore(subscribe, getMount, () => null);
	return mount ? createPortal(<PlanPopup {...props} />, mount) : null;
}

const PopupDiagram = memo(PlanDiagram);
const subscribeNever = () => () => {};

export function PlanPopup({ messages, tree: providedTree, baseStatuses, onClose, nodeLink, onFollowNode }: PlanPopupProps) {
	const tree = useMemo(() => providedTree === undefined ? latestTree(messages) : providedTree, [messages, providedTree]);
	const statuses = useMemo(
		() => (tree ? mergePlanStatuses(tree, baseStatuses, derivePlanStatuses(tree, messages as Parameters<typeof derivePlanStatuses>[1])) : null),
		[tree, baseStatuses, messages],
	);
	const statusOf = useCallback((id: string): PlanNodeStatus => (statuses ? derivedNodeStatus(statuses, id) : "upcoming"), [statuses]);

	const rootRef = useRef<HTMLDivElement>(null);
	const layer = usePageSurfaceLayer({
		enabled: true, rootRef,
		onClose: () => { onClose(); return "closed"; },
	});


	// ── pan/zoom viewport (harvested semantics: fit floor = the default) ──
	// The full canvas owns pan and fit. The close and zoom overlays don't
	// take space from it.
	const viewportRef = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState({ w: 0, h: 0 });
	useLayoutEffect(() => {
		const el = viewportRef.current;
		if (!el) return;
		const read = () => ({ w: el.clientWidth, h: el.clientHeight });
		let last = read();
		if (last.w && last.h) setSize(last);
		if (typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(() => {
			const next = read();
			if (next.w === last.w && next.h === last.h) return;
			last = next;
			flushSync(() => setSize(next));
		});
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	// Fit and draw the same measured ink box, including room for the glow.
	// Keep server markup deterministic, but don't lay out an estimated DAG
	// on a client open: only the probe needs to mount before measuring.
	const client = useSyncExternalStore(subscribeNever, () => true, () => false);
	const plan = usePlanLayout(tree, !client);
	const { layout } = plan;
	const box = useMemo(() => ({
		w: Math.max(layout.width, 1) + 2 * POPUP_PAD,
		h: Math.max(layout.height, 1) + 2 * POPUP_PAD,
	}), [layout.width, layout.height]);
	const ready = Boolean(tree && plan.measured && size.w && size.h);
	const fitZoom = fitZoomFor(box, size);
	const fitted = fitGraphView(box, size, fitZoom);

	// Auto-fit is derived in the same commit, not applied by an effect.
	// Store viewport state only for interactions; on resize keep the same
	// graph point under the viewport center while above the new floor.
	const [adjusted, setAdjusted] = useState<{ view: Viewport; size: typeof size; box: typeof box } | null>(null);
	const viewFor = (state: typeof adjusted): Viewport => {
		if (!state || state.view.zoom <= fitZoom + 1e-9) return fitted;
		if (state.size === size) return state.view;
		return { ...state.view, x: state.view.x + (size.w - state.size.w) / 2, y: state.view.y + (size.h - state.size.h) / 2 };
	};
	const view = viewFor(adjusted);
	const atFloor = view === fitted;
	const animateTransform = adjusted?.size === size && adjusted.box === box;
	useLayoutEffect(() => {
		// Don't resurrect an obsolete zoom if a later resize lowers the floor.
		if (adjusted && ready && atFloor && !animateTransform) setAdjusted(null);
	}, [adjusted, ready, atFloor, animateTransform]);
	const updateView = (update: (view: Viewport) => Viewport) => {
		if (!ready) return;
		setAdjusted(previous => {
			const current = viewFor(previous);
			const next = update(current);
			return next === current ? previous : { view: next, size, box };
		});
	};
	const onWheel = useEffectEvent((e: WheelEvent) => {
		e.preventDefault();
		if (!ready) return;
		const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
		const factor = Math.exp(-dy * 0.0015);
		const rect = viewportRef.current!.getBoundingClientRect();
		updateView(v => zoomedGraphView(v, factor, fitZoom, { x: e.clientX - rect.left, y: e.clientY - rect.top }, box, size));
	});
	useLayoutEffect(() => {
		// Wheel includes the sibling corner X. Keep one non-passive listener
		// for this frame, including across resize and zoom.
		const frame = rootRef.current;
		if (!frame) return;
		const wheel = (event: WheelEvent) => onWheel(event);
		frame.addEventListener("wheel", wheel, { passive: false });
		return () => frame.removeEventListener("wheel", wheel);
	}, []);

	// Smooth zoom: the transform eases between states (CSS retargets from the
	// current computed value, so chained wheel ticks stay fluid). Panning is
	// per-frame — the transition is off while dragging or it rubber-bands.
	const [panning, setPanning] = useState(false);
	const draggedLinks = useRef(new Set<Element>());
	const pointers = useRef(new Map<number, { x: number; y: number; type: string; link: Element | null }>());
	const pointInView = (e: React.PointerEvent<HTMLDivElement>) => {
		const rect = e.currentTarget.getBoundingClientRect();
		return { x: e.clientX - rect.left, y: e.clientY - rect.top, type: e.pointerType };
	};
	const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		if (!ready || e.button !== 0 || (e.target as Element).closest("button")) return;
		const active = pointers.current;
		const first = active.values().next().value;
		if (first && (active.size >= 2 || first.type !== "touch" || e.pointerType !== "touch")) return;
		const link = (e.target as Element).closest("a");
		if (!first) draggedLinks.current.clear();
		if (atFloor && !link && e.pointerType !== "touch") return;
		if (first) {
			if (first.link) draggedLinks.current.add(first.link);
			if (link) draggedLinks.current.add(link);
		}
		active.set(e.pointerId, { ...pointInView(e), link });
		(link ?? e.currentTarget).setPointerCapture(e.pointerId);
		setPanning(true);
	};
	const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		const active = pointers.current;
		const from = active.get(e.pointerId);
		if (!from) return;
		const to = { ...pointInView(e), link: from.link };
		if (from.link && (from.x !== to.x || from.y !== to.y)) draggedLinks.current.add(from.link);
		active.set(e.pointerId, to);
		const other = active.size === 2 ? [...active.values()].find(point => point !== to) : undefined;
		updateView(v => {
			if (other) return pinchedGraphView(v, from, to, other, fitZoom, box, size);
			if (v.zoom <= fitZoom + 1e-9) return v;
			return { ...v, x: v.x + to.x - from.x, y: v.y + to.y - from.y };
		});
	};
	const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		if (!pointers.current.delete(e.pointerId)) return;
		setPanning(pointers.current.size > 0);
	};
	const clickNode = useCallback((href: string, e: React.MouseEvent<Element>) => {
		// Keyboard activation has no click count and is never part of a drag.
		if (e.detail !== 0 && draggedLinks.current.delete(e.currentTarget)) {
			e.preventDefault();
			return;
		}
		if (!onFollowNode || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
		e.preventDefault();
		onFollowNode(href);
	}, [onFollowNode]);
	const stepZoom = (factor: number) => {
		updateView(v => zoomedGraphView(v, factor, fitZoom, { x: size.w / 2, y: size.h / 2 }, box, size));
	};
	const fitView = () => updateView(view => view === fitted ? view : fitted);

	const markerId = useId().replace(/[^a-zA-Z0-9-]/g, "");

	return (
		<InteractionLayerOwner.Provider value={layer.id}>
		<PageSurfaceFrame ref={rootRef} data-testid="plan-popup" data-sidebar-swipe-ignore="" zIndex={layer.zIndex}
			role="region" aria-label="The full plan"
			cornerClose={{ onClose, testId: "plan-popup-close", wrap: button => <Hint label="Close" binding="escape" side="left">{button}</Hint> }}>
			<div
				ref={viewportRef}
				data-plan-viewport=""
				className={cn(
					"relative min-h-0 flex-1 touch-none overflow-hidden select-none",
					atFloor ? "cursor-default" : panning ? "cursor-grabbing" : "cursor-grab",
				)}
				onPointerDown={startDrag}
				onPointerMove={moveDrag}
				onPointerUp={endDrag}
				onPointerCancel={endDrag}
				onLostPointerCapture={endDrag}
			>
				{tree ? (
					<>
						{(!client || ready) && <div
							className="absolute top-0 left-0 origin-top-left"
							style={{
								transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
								visibility: ready ? undefined : "hidden",
								// Animate deliberate zooms, not the initial fit or a refit
								// caused by a new viewport or new graph bounds.
								transition: !panning && animateTransform ? "transform 180ms ease-out" : "none",
							}}
						>
							<PopupDiagram
								layout={layout}
								nodes={tree.nodes}
								edges={tree.edges}
								statusOf={statusOf}
								glowId={statuses?.current ?? null}
								markerId={markerId}
								pad={POPUP_PAD}
								nodeLink={nodeLink}
								onNodeClick={clickNode}
								naturalSize
							/>
						</div>}
						<PlanLayoutProbe probe={plan.probe} />
						<div className="pointer-events-none absolute inset-x-2 bottom-2 flex flex-wrap items-end justify-between gap-2">
							<span className="min-w-0 text-xs text-muted-foreground/60">Drag to pan · <span className="md:hidden">pinch</span><span className="hidden md:inline">scroll</span> to zoom</span>
							<div className="ml-auto flex max-w-full flex-wrap justify-end gap-1">
								<Hint label="Zoom out" side="bottom">
									<button
										type="button"
										aria-label="Zoom out"
										onClick={() => stepZoom(1 / 1.25)}
										className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
									>
										<MinusIcon className="size-3.5" />
									</button>
								</Hint>
								<Hint label="Fit plan to screen" side="bottom">
									<button
										type="button"
										aria-label="Fit plan to screen"
										onClick={fitView}
										data-testid="plan-popup-fit"
										className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
									>
										<MaximizeIcon className="size-3.5" />
									</button>
								</Hint>
								<Hint label="Zoom in" side="bottom">
									<button
										type="button"
										aria-label="Zoom in"
										onClick={() => stepZoom(1.25)}
										className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
									>
										<PlusIcon className="size-3.5" />
									</button>
								</Hint>
							</div>
						</div>
					</>
				) : (
					<div className="flex h-full items-center justify-center text-sm text-muted-foreground">
						No plan in this session yet.
					</div>
				)}
			</div>
		</PageSurfaceFrame>
		</InteractionLayerOwner.Provider>
	);
}
