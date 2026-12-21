import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clampDragged, fitFloatingHeightAt, fitFloatingFrame, resizeFloatingFrame, FLOATING_WINDOW_MIN_HEIGHT, FLOATING_WINDOW_WIDTH, type FloatingResizeEdge } from "../components/floating-window-geometry.ts";

const viewport = { width: 1400, height: 900 };

describe("clampDragged", () => {
	it("keeps a dragged window fully inside the window", () => {
		assert.deepEqual(clampDragged({ x: -50, y: -20 }, { width: 416, height: 300 }, viewport), { x: 8, y: 8 });
		assert.deepEqual(clampDragged({ x: 1300, y: 800 }, { width: 416, height: 300 }, viewport), { x: 1400 - 416 - 8, y: 900 - 300 - 8 });
		assert.deepEqual(clampDragged({ x: 200, y: 150 }, { width: 416, height: 300 }, viewport), { x: 200, y: 150 });
	});
});

describe("native traffic-light corner", () => {
	const desktop = { ...viewport, trafficLights: { width: 92, height: 60 } };
	it("excludes only the corner, using the closest available edge", () => {
		assert.deepEqual(clampDragged({ x: 80, y: 10 }, { width: 416, height: 300 }, desktop), { x: 92, y: 10 });
		assert.deepEqual(clampDragged({ x: 8, y: 50 }, { width: 416, height: 300 }, desktop), { x: 8, y: 60 });
		assert.deepEqual(clampDragged({ x: 200, y: 8 }, { width: 416, height: 300 }, desktop), { x: 200, y: 8 });
	});
	it("fits resized/full-width frames below the corner across native zoom factors", () => {
		for (const zoom of [0.8, 1, 1.5, 2]) {
			const vp = { width: 350, height: 300, trafficLights: { width: 92 / zoom, height: 60 / zoom } };
			for (const width of [200, 334]) for (const height of [160, 900]) for (const x of [-50, 8, 80, 300]) for (const y of [-10, 8, 50, 280]) {
				const frame = fitFloatingHeightAt({ x, y, height }, width, vp);
				assert.ok(frame.x >= 8 && frame.y >= 8);
				assert.ok(frame.x + width <= vp.width - 8);
				assert.ok(frame.y + frame.height <= vp.height - 8);
				assert.ok(frame.x >= vp.trafficLights.width || frame.y >= vp.trafficLights.height);
			}
		}
	});
});

it("a host window can clear right-hand desktop controls without reserving the entire top edge", () => {
	const vp = { width: 900, height: 600, windowControls: { width: 140, height: 36 } };
	assert.deepEqual(clampDragged({ x: 470, y: 8 }, { width: 416, height: 300 }, vp), { x: 470, y: 36 });
	assert.deepEqual(clampDragged({ x: 350, y: 8 }, { width: 416, height: 300 }, vp), { x: 344, y: 8 });
	assert.deepEqual(fitFloatingFrame({ x: 0, y: 0, width: 1950, height: 1950 }, vp), { x: 8, y: 36, width: 884, height: 556 });
});

describe("eight-edge/corner resizing", () => {
	const frame = { x: 400, y: 300, width: 600, height: 300 };
	it("keeps the opposite edge fixed for every handle", () => {
		for (const edge of ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as FloatingResizeEdge[]) {
			const next = resizeFloatingFrame(frame, edge, { x: 40, y: 30 }, viewport);
			assert.equal(next.x, edge.includes("w") ? 440 : 400, edge);
			assert.equal(next.y, edge.includes("n") ? 330 : 300, edge);
			assert.equal(next.width, edge.includes("w") ? 560 : edge.includes("e") ? 640 : 600, edge);
			assert.equal(next.height, edge.includes("n") ? 270 : edge.includes("s") ? 330 : 300, edge);
		}
	});
	it("retains the default width and vertical minimum, with viewport bounds winning", () => {
		assert.equal(resizeFloatingFrame(frame, "e", { x: -2000, y: 0 }, viewport).width, FLOATING_WINDOW_WIDTH);
		const west = resizeFloatingFrame(frame, "w", { x: 2000, y: 0 }, viewport);
		assert.equal(west.width, FLOATING_WINDOW_WIDTH); assert.equal(west.x + west.width, frame.x + frame.width);
		assert.equal(resizeFloatingFrame(frame, "s", { x: 0, y: -2000 }, viewport).height, FLOATING_WINDOW_MIN_HEIGHT);
		assert.equal(resizeFloatingFrame(frame, "s", { x: 0, y: 2000 }, viewport).height, 900 - 300 - 8);
		assert.equal(resizeFloatingFrame(frame, "n", { x: 0, y: 2000 }, viewport).height, FLOATING_WINDOW_MIN_HEIGHT);
		assert.equal(resizeFloatingFrame({ ...frame, height: 100 }, "e", { x: 100, y: 0 }, viewport).height, 100, "horizontal changes don't force a taller composer");
		const tiny = fitFloatingFrame(frame, { width: 300, height: 100 });
		assert.equal(tiny.width, 284); assert.equal(tiny.height, 84);
	});
	it("bounds all eight handles at extreme pointer positions and native zooms", () => {
		for (const zoom of [0.5, 0.8, 1, 1.5, 2]) for (const windowWidth of [300, 800, 1400]) {
			const vp = { width: windowWidth, height: 300, trafficLights: { width: 92 / zoom, height: 60 / zoom } };
			for (const edge of ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as FloatingResizeEdge[]) for (const travel of [{ x: -5000, y: -5000 }, { x: 5000, y: 5000 }]) {
				const next = resizeFloatingFrame(frame, edge, travel, vp);
				assert.ok(next.width >= Math.min(FLOATING_WINDOW_WIDTH, vp.width - 16));
				assert.ok(next.x >= 8 && next.y >= 8);
				assert.ok(next.x + next.width <= vp.width - 8); assert.ok(next.y + next.height <= vp.height - 8);
				assert.ok(next.x >= vp.trafficLights.width || next.y >= vp.trafficLights.height);
			}
		}
	});
	it("keeps a chosen width on subsequent drag/fit operations", () => {
		const wide = resizeFloatingFrame(frame, "w", { x: -250, y: 0 }, viewport);
		assert.equal(wide.width, 850);
		assert.equal(fitFloatingFrame({ ...wide, x: 700 }, viewport).width, 850);
	});
});
