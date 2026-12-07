import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeComposerTransition, type ComposerRect } from "../components/mobile-composer-layout";

function rect(left: number, top: number, width: number, height: number): ComposerRect {
	return { left, top, width, height, bottom: top + height };
}

describe("computeComposerTransition", () => {
	it("computes upward row height growth and FLIP editor motion when expanding", () => {
		const plan = computeComposerTransition({
			beforeRow: rect(12, 788, 366, 48),
			afterRow: rect(12, 744, 366, 92),
			beforeEditor: rect(58, 790, 170, 44),
			afterEditor: rect(14, 746, 362, 44),
			wasExpanded: false,
			expanded: true,
		});
		assert.ok(plan);
		assert.equal(plan.duration, 220);
		assert.deepEqual(plan.rowHeight, { from: 48, to: 92 });
		assert.deepEqual(plan.editor, {
			dx: 44,
			dy: 44,
			rightClip: 192,
			bottomClip: 0,
			fromOpacity: 0.72,
		});
	});

	it("computes downward row height shrink and FLIP return motion when collapsing", () => {
		const plan = computeComposerTransition({
			beforeRow: rect(12, 744, 366, 92),
			afterRow: rect(12, 788, 366, 48),
			beforeEditor: rect(14, 746, 362, 44),
			afterEditor: rect(58, 790, 170, 44),
			wasExpanded: true,
			expanded: false,
		});
		assert.ok(plan);
		assert.equal(plan.duration, 200);
		assert.deepEqual(plan.rowHeight, { from: 92, to: 48 });
		assert.deepEqual(plan.editor, {
			dx: -44,
			dy: -44,
			rightClip: 0,
			bottomClip: 0,
			fromOpacity: 0.82,
		});
	});

	it("animates portrait to landscape orientation collapse smoothly", () => {
		const plan = computeComposerTransition({
			beforeRow: rect(12, 720, 366, 116),
			afterRow: rect(12, 332, 820, 48),
			beforeEditor: rect(14, 722, 362, 68),
			afterEditor: rect(58, 334, 624, 44),
			wasExpanded: true,
			expanded: false,
		});
		assert.ok(plan);
		assert.equal(plan.duration, 200);
		assert.deepEqual(plan.rowHeight, { from: 116, to: 48 });
		assert.equal(plan.editor?.dx, -44);
		assert.equal(plan.editor?.dy, -68);
		assert.equal(plan.editor?.rightClip, 0);
	});

	it("animates landscape to portrait orientation expansion without negative clip", () => {
		const plan = computeComposerTransition({
			beforeRow: rect(12, 332, 820, 48),
			afterRow: rect(12, 696, 366, 140),
			beforeEditor: rect(58, 334, 624, 44),
			afterEditor: rect(14, 698, 362, 92),
			wasExpanded: false,
			expanded: true,
		});
		assert.ok(plan);
		assert.equal(plan.duration, 220);
		assert.deepEqual(plan.rowHeight, { from: 48, to: 140 });
		assert.equal(plan.editor?.dx, 44);
		assert.equal(plan.editor?.dy, 92);
		assert.equal(plan.editor?.rightClip, 0);
		assert.equal(plan.editor?.bottomClip, 48);
	});

	it("animates multi-line growth while staying expanded without opacity flicker", () => {
		const plan = computeComposerTransition({
			beforeRow: rect(12, 720, 366, 116),
			afterRow: rect(12, 696, 366, 140),
			beforeEditor: rect(14, 722, 362, 68),
			afterEditor: rect(14, 698, 362, 92),
			wasExpanded: true,
			expanded: true,
		});
		assert.ok(plan);
		assert.equal(plan.duration, 160);
		assert.deepEqual(plan.rowHeight, { from: 116, to: 140 });
		assert.deepEqual(plan.editor, {
			dx: 0,
			dy: 24,
			rightClip: 0,
			bottomClip: 0,
			fromOpacity: 1,
		});
	});

	it("returns null when layout and geometry are unchanged", () => {
		const plan = computeComposerTransition({
			beforeRow: rect(12, 788, 366, 48),
			afterRow: rect(12, 788, 366, 48),
			beforeEditor: rect(58, 790, 170, 44),
			afterEditor: rect(58, 790, 170, 44),
			wasExpanded: false,
			expanded: false,
		});
		assert.equal(plan, null);
	});
});
