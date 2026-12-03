import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PlanMarginalia, planExists } from "../components/plan-window.tsx";
import { PlanPopup, type PopupMessage } from "../components/plan-block.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { blockLayout, chartMeasure, edgePathD, type LayoutNode } from "../components/plan-layout.ts";
import type { PlanTree } from "../src/core/contracts.ts";
import { chatStore } from "../src/store/chats.ts";
import { GET as getChatRoute } from "../app/api/chats/[id]/route.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../config.ts";

// The plan marginalia: the bare diagram in the dock band's right flank —
// full plan (padded viewBox, meet-fit), statuses + glow live by derivation,
// nothing until a tree exists. Positioning and fade live in DockOverlay.

const CHAIN: PlanTree = {
	nodes: [
		{ id: "a", title: "Alpha" },
		{ id: "b", title: "Beta" },
		{ id: "c", title: "Gamma" },
	],
	edges: [
		{ from: "a", to: "b" },
		{ from: "b", to: "c" },
	],
	version: 1,
};

/** A transcript with a successful plan_init (carrying `tree`) and
 *  optionally a tagged quiz call. */
function transcript(tree: PlanTree, taggedNodeId?: string): PopupMessage[] {
	return [
		{ id: "m1", role: "user", parts: [] } as never,
		{
			id: "m2",
			role: "assistant",
			parts: [{ type: "tool-plan_init", state: "output-available", output: { ok: true, tree } }],
		} as never,
		...(taggedNodeId
			? [
					{
						id: "m3",
						role: "assistant",
						parts: [{ type: "tool-quiz", state: "input-available", input: { nodeId: taggedNodeId } }],
					} as never,
				]
			: []),
	];
}

describe("planExists", () => {
	it("false without a tree — the phantom-click gate (owner report, 2026-10-01)", () => {
		// A JSX element is always truthy; the WRAPPER must gate on real
		// presence or an invisible clickable button sits in the flank.
		assert.equal(planExists([]), false);
		assert.equal(planExists(transcript({ nodes: [], edges: [], version: 0 })), false);
	});

	it("true once the transcript holds a plan tree", () => {
		assert.equal(planExists(transcript(CHAIN)), true);
	});
});

describe("PlanMarginalia render", () => {
	it("renders nothing until a tree exists", () => {
		assert.equal(renderToStaticMarkup(<PlanMarginalia messages={[]} />), "");
	});

	it("renders the FULL plan (padded full-extent viewBox), not a windowed crop", () => {
		const html = renderToStaticMarkup(<PlanMarginalia messages={transcript(CHAIN)} />);
		// The viewBox covers the whole layout plus the glow-clearing pad —
		// never the retired window's 2:1 crop.
		const layout = blockLayout(CHAIN.nodes, CHAIN.edges, chartMeasure);
		const pad = 24; // MARGIN_PAD: GRAPH_PAD + 16 (glow halo clearance)
		const vb = `viewBox="${-pad} ${-pad} ${layout.width + 2 * pad} ${layout.height + 2 * pad}"`;
		assert.ok(html.includes(vb), `expected ${vb} in the svg`);
		assert.ok(!/viewBox="-?\d+(\.\d+)? -?\d+(\.\d+)? 360 180"/.test(html), "the windowed viewBox is retired");
		// Meet-fit mode: the svg fills the band box (h-full w-full), letting
		// preserveAspectRatio contain the diagram in the flank.
		assert.ok(html.includes('font-family:var(--font-prose)'), "fill mode classes");
	});

	it("glows the current node and dims the not-yet-visited (live statuses)", () => {
		const html = renderToStaticMarkup(<PlanMarginalia messages={transcript(CHAIN, "b")} />);
		// The yellow blurred halo marks the tagged check's node…
		assert.ok(html.includes("fill-yellow-400/25"), "glow on the current node");
		assert.ok(html.includes('data-testid="plan-node-b" data-status="current"'), "b is current");
		// …and arrows into upcoming nodes carry the dimmed head.
		assert.ok(
			html.includes("url(#:r0:-dim)") || /url\(#\S*-dim\)/.test(html),
			"dimmed arrowhead into the upcoming node",
		);
	});

	it("renders full plan and merges pre-tail baseStatuses when messages are tail-sliced without plan_init", () => {
		// Tail messages have only a quiz on "c" — plan_init and earlier quiz on "a"/"b" were omitted pre-tail.
		const tailOnly: PopupMessage[] = [
			{
				parts: [{ type: "tool-quiz", state: "input-available", input: { nodeId: "c" } }],
			},
		];
		const html = renderToStaticMarkup(
			<PlanMarginalia messages={tailOnly} tree={CHAIN} baseStatuses={{ current: "b", visited: ["a"] }} />,
		);
		assert.ok(html.includes('data-testid="plan-node-a" data-status="visited"'), "pre-tail visited node a stays visited");
		assert.ok(html.includes('data-testid="plan-node-b" data-status="visited"'), "pre-tail current node b promoted to visited");
		assert.ok(html.includes('data-testid="plan-node-c" data-status="current"'), "live tail node c is current");

		// PlanPopup also merges pre-tail statuses before earlier messages are loaded.
		const popupHtml = renderToStaticMarkup(
			<InteractionLayersProvider>
				<PlanPopup messages={[]} tree={CHAIN} baseStatuses={{ current: "b", visited: ["a"] }} onClose={() => {}} />
			</InteractionLayersProvider>,
		);
		assert.ok(popupHtml.includes('data-testid="plan-node-a" data-status="visited"'), "popup preserves pre-tail visited node a");
		assert.ok(popupHtml.includes('data-testid="plan-node-b" data-status="current"'), "popup preserves pre-tail current node b");
	});

	it("GET /api/chats/[id]?tail=... returns server-derived planStatuses from full history when truncated", async () => {
		const chat = chatStore.createChat("Truncated plan statuses");
		try {
			chatStore.saveTree(chat.id, CHAIN);
			const now = Date.now();
			const messages: Array<Record<string, unknown>> = [
				{ id: "u0", role: "user", content: "Start", timestamp: now },
				{
					id: "a0", role: "assistant", api: "anthropic-messages", provider: "anthropic", model: "test",
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: "toolUse", timestamp: now + 1,
					content: [{ type: "toolCall", id: "q_a", name: "quiz", arguments: { nodeId: "a", question: "Q1" } }],
				},
				{ id: "tr_a", role: "toolResult", toolCallId: "q_a", toolName: "quiz", content: [{ type: "text", text: "{}" }], isError: false, timestamp: now + 2 },
				{
					id: "a1", role: "assistant", api: "anthropic-messages", provider: "anthropic", model: "test",
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: "toolUse", timestamp: now + 3,
					content: [{ type: "toolCall", id: "q_b", name: "quiz", arguments: { nodeId: "b", question: "Q2" } }],
				},
				{ id: "tr_b", role: "toolResult", toolCallId: "q_b", toolName: "quiz", content: [{ type: "text", text: "{}" }], isError: false, timestamp: now + 4 },
			];
			// Add 6 more user/assistant pairs so ?tail=2 truncates out the early quiz calls.
			for (let i = 0; i < 6; i++) {
				messages.push(
					{ id: `u_late_${i}`, role: "user", content: `Follow up ${i}`, timestamp: now + 10 + i * 2 },
					{
						id: `a_late_${i}`, role: "assistant", api: "anthropic-messages", provider: "anthropic", model: "test",
						usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
						stopReason: "stop", timestamp: now + 11 + i * 2,
						content: [{ type: "text", text: `Reply ${i}` }],
					},
				);
			}
			chatStore.saveMessages(chat.id, messages as never);

			const res = await getChatRoute(new Request(`http://localhost/api/chats/${chat.id}?tail=2`), { params: Promise.resolve({ id: chat.id }) });
			assert.equal(res.status, 200);
			const body = (await res.json()) as { truncated?: boolean; planStatuses?: { current: string | null; visited: string[] } | null };
			assert.equal(body.truncated, true);
			assert.deepEqual(body.planStatuses, { current: "b", visited: ["a"] });
		} finally {
			fs.unlinkSync(path.join(PATHS.chats, `${chat.id}.json`));
		}
	});
});

// ─── The canvas must cover the arrows (owner, 2026-10-10) ────────────────────
// The owner's REAL linear-algebra plan (chat_mv19m6xe, plan_init's mermaid
// parsed to nodes/edges — golden fixtures use real data, owner ruling
// 2026-10-10): a cross-column edge's bezier control points reached x=776
// while dagre's node-extent width was 754 — 14px of arrow clipped at the
// viewBox edge (the Hume plan cut 20px the same way).
const LINEAR_ALGEBRA_NODES: LayoutNode[] = [
{ id: "vector-space-axioms", title: "What a vector space is" },
	{ id: "span-basis-dimension", title: "Span, basis, dimension" },
	{ id: "matrix-as-map", title: "Matrices as maps" },
	{ id: "elimination-rank", title: "Elimination exposes rank" },
	{ id: "determinant-volume", title: "Det as volume scaling" },
	{ id: "orthogonality-complements", title: "Orthogonality and complements" },
	{ id: "projection-theorem", title: "The projection theorem" },
	{ id: "transpose-adjoint", title: "The transpose as bridge" },
	{ id: "normal-equations", title: "Least squares, normal equations" },
	{ id: "eigen-diagonalization", title: "Eigenvectors as coordinates" },
	{ id: "spectral-theorem", title: "The spectral theorem" },
	{ id: "pca-synthesis", title: "Goal: PCA and least-squares derivations" }
];
const LINEAR_ALGEBRA_EDGES: ReadonlyArray<{ from: string; to: string }> = [
{ from: "span-basis-dimension", to: "matrix-as-map" },
	{ from: "matrix-as-map", to: "elimination-rank" },
	{ from: "matrix-as-map", to: "determinant-volume" },
	{ from: "matrix-as-map", to: "orthogonality-complements" },
	{ from: "span-basis-dimension", to: "orthogonality-complements" },
	{ from: "orthogonality-complements", to: "projection-theorem" },
	{ from: "orthogonality-complements", to: "transpose-adjoint" },
	{ from: "matrix-as-map", to: "transpose-adjoint" },
	{ from: "projection-theorem", to: "normal-equations" },
	{ from: "transpose-adjoint", to: "normal-equations" },
	{ from: "matrix-as-map", to: "normal-equations" },
	{ from: "determinant-volume", to: "eigen-diagonalization" },
	{ from: "matrix-as-map", to: "eigen-diagonalization" },
	{ from: "span-basis-dimension", to: "eigen-diagonalization" },
	{ from: "eigen-diagonalization", to: "spectral-theorem" },
	{ from: "transpose-adjoint", to: "spectral-theorem" },
	{ from: "orthogonality-complements", to: "spectral-theorem" },
	{ from: "spectral-theorem", to: "pca-synthesis" },
	{ from: "normal-equations", to: "pca-synthesis" }
];

describe("blockLayout ink extent", () => {
	it("covers every edge path's control points — arrows never clip (owner, 2026-10-10)", () => {
		const L = blockLayout(LINEAR_ALGEBRA_NODES, LINEAR_ALGEBRA_EDGES, chartMeasure);
		// The viewBox extent must reach the furthest control point of
		// every drawn edge (a bezier never leaves its control-point hull).
		let ctrlMaxX = -Infinity;
		for (const e of LINEAR_ALGEBRA_EDGES) {
			const pts = L.edgePts.get(`${e.from}->${e.to}`);
			if (!pts) continue;
			const target = {
				x: L.x.get(e.to)!,
				y: L.y.get(e.to)!,
				w: L.nodeW.get(e.to)!,
				h: L.nodeH.get(e.to)!,
			};
			const nums = edgePathD(pts, target).match(/-?\d+(?:\.\d+)?/g) ?? [];
			for (let i = 0; i + 1 < nums.length; i += 2)
				ctrlMaxX = Math.max(ctrlMaxX, parseFloat(nums[i]!));
		}
		assert.ok(ctrlMaxX > -Infinity, "the fixture has edges");
		assert.ok(
			ctrlMaxX <= (L.originX ?? 0) + L.width + 0.5,
			`control point ${ctrlMaxX} exceeds the canvas right edge ${(L.originX ?? 0) + L.width}`,
		);
	});

	it("the real plan's overhang actually EXTENDS the canvas past the node extent", () => {
		const L = blockLayout(LINEAR_ALGEBRA_NODES, LINEAR_ALGEBRA_EDGES, chartMeasure);
		let nodeMaxX = -Infinity;
		for (const n of LINEAR_ALGEBRA_NODES)
			nodeMaxX = Math.max(nodeMaxX, (L.x.get(n.id) ?? 0) + (L.nodeW.get(n.id) ?? 0));
		// Pre-fix dagre width was 754 with ink at 776 — width must stay ≥
		// ink, which here strictly exceeds the node extent.
		assert.ok(L.width > nodeMaxX + 1, `layout width ${L.width} should exceed node extent ${nodeMaxX}`);
	});
});
