import assert from "node:assert/strict";
import { it } from "node:test";
import { openingGraphPositions } from "../components/graph-canvas.ts";
import { DEFAULT_PHYSICS_TUNING as physics } from "../src/core/render-settings.ts";

function graph() {
	const nodes = Array.from({ length: 48 }, (_, i) => ({ id: `node${i}` }));
	const positions = Object.fromEntries(nodes.map(({ id }, i) => {
		const angle = i * Math.PI * 2 / nodes.length;
		return [id, { x: 800 * Math.cos(angle), y: 800 * Math.sin(angle) }];
	}));
	const edges = nodes.slice(1).map(({ id }, i) => ({ from: `node${i}`, to: id }));
	for (const [from, to] of [["node4", "new1"], ["new1", "new2"], ["new2", "new3"], ["node30", "old"]] as const) {
		nodes.push({ id: to });
		edges.push({ from, to });
	}
	positions.old = { x: 1100, y: 900 };
	return { nodes, edges, positions, clusters: [] };
}

it("before fitting the camera, both the new chain and the stretched saved node are near their neighbors", () => {
	const data = graph();
	const snapshot = structuredClone(data);
	const opening = openingGraphPositions(data, physics);
	assert.deepEqual(data, snapshot);
	assert.deepEqual(openingGraphPositions(data, physics), opening, "reopening does not advance physics");
	assert.equal(opening.size, data.nodes.length);
	for (const { from, to } of data.edges.slice(-4)) {
		const a = opening.get(from)!;
		const b = opening.get(to)!;
		const distance = Math.hypot(a.x - b.x, a.y - b.y);
		assert.ok(distance > 1 && distance < 200, `${from} → ${to}: ${distance}`);
	}
});

it("a complete ledger also gets the live forces without changing stored positions", () => {
	const data = graph();
	data.positions = Object.fromEntries(openingGraphPositions(data, physics));
	data.positions.old = { x: 1100, y: 900 };
	const p = openingGraphPositions(data, physics);
	const a = p.get("node30")!;
	const b = p.get("old")!;
	assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 200);
	assert.deepEqual(data.positions.old, { x: 1100, y: 900 });
});

it("missing or malformed coordinates use deterministic seeds, including junctions and detached groups", () => {
	const data = {
		nodes: ["a", "b", "arg_c", "c", "d", "e"].map(id => ({ id })),
		edges: [{ from: "a", to: "arg_c" }, { from: "b", to: "arg_c" }, { from: "arg_c", to: "c" }, { from: "d", to: "e" }],
		clusters: [], impLinks: [{ id: "arg_c", premises: ["a", "b"], conclusion: "c" }],
	};
	for (const positions of [undefined, { a: { x: 300, y: 450 }, b: { x: NaN, y: 10 } }]) {
		const p = openingGraphPositions({ ...data, positions }, physics);
		assert.deepEqual(p, openingGraphPositions({ ...data, positions }, physics));
		assert.equal(p.size, data.nodes.length);
		for (const { x, y } of p.values()) assert.ok(Number.isFinite(x) && Number.isFinite(y));
	}
});

it("without links there is no pull on saved nodes and orphans do not land on the origin", () => {
	const a = { x: 25, y: 50 };
	const p = openingGraphPositions({ nodes: [{ id: "a" }, { id: "b" }], edges: [], clusters: [], positions: { a } }, physics);
	assert.deepEqual(p.get("a"), a);
	assert.notDeepEqual(p.get("b"), { x: 0, y: 0 });
});
