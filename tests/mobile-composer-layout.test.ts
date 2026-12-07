import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	COLLAPSE_DURATION_MS,
	computeComposerTransition,
	EXPAND_DURATION_MS,
	MOBILE_COMPOSER_EASING,
	RESIZE_DURATION_MS,
	type ComposerRect,
} from "../components/mobile-composer-layout";

function rect(left: number, top: number, width: number, height: number): ComposerRect {
	return { left, top, width, height, bottom: top + height };
}

describe("computeComposerTransition", () => {
	it("computes upward row height growth, shell radius morph, and FLIP editor motion when expanding", () => {
		const plan = computeComposerTransition({
			beforeRow: rect(12, 788, 366, 48),
			afterRow: rect(12, 744, 366, 92),
			beforeEditor: rect(58, 790, 170, 44),
			afterEditor: rect(14, 746, 362, 44),
			wasExpanded: false,
			expanded: true,
		});
		assert.ok(plan);
		assert.equal(plan.duration, EXPAND_DURATION_MS);
		assert.equal(plan.easing, MOBILE_COMPOSER_EASING);
		assert.deepEqual(plan.rowHeight, { from: 48, to: 92 });
		assert.deepEqual(plan.shellRadius, { from: 24, to: 20 });
		assert.deepEqual(plan.editor, {
			dx: 44,
			dy: 44,
			rightClip: 192,
			bottomClip: 0,
			fromOpacity: 0.84,
		});
	});

	it("computes downward row height shrink, shell radius return, and FLIP motion when collapsing", () => {
		const plan = computeComposerTransition({
			beforeRow: rect(12, 744, 366, 92),
			afterRow: rect(12, 788, 366, 48),
			beforeEditor: rect(14, 746, 362, 44),
			afterEditor: rect(58, 790, 170, 44),
			wasExpanded: true,
			expanded: false,
		});
		assert.ok(plan);
		assert.equal(plan.duration, COLLAPSE_DURATION_MS);
		assert.equal(plan.easing, MOBILE_COMPOSER_EASING);
		assert.deepEqual(plan.rowHeight, { from: 92, to: 48 });
		assert.deepEqual(plan.shellRadius, { from: 20, to: 24 });
		assert.deepEqual(plan.editor, {
			dx: -44,
			dy: -44,
			rightClip: 0,
			bottomClip: 0,
			fromOpacity: 0.88,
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
		assert.equal(plan.duration, COLLAPSE_DURATION_MS);
		assert.deepEqual(plan.rowHeight, { from: 116, to: 48 });
		assert.deepEqual(plan.shellRadius, { from: 20, to: 24 });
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
		assert.equal(plan.duration, EXPAND_DURATION_MS);
		assert.deepEqual(plan.rowHeight, { from: 48, to: 140 });
		assert.deepEqual(plan.shellRadius, { from: 24, to: 20 });
		assert.equal(plan.editor?.dx, 44);
		assert.equal(plan.editor?.dy, 92);
		assert.equal(plan.editor?.rightClip, 0);
		assert.equal(plan.editor?.bottomClip, 48);
	});

	it("animates multi-line growth and shrink while staying expanded without opacity flicker", () => {
		const grow = computeComposerTransition({
			beforeRow: rect(12, 720, 366, 116),
			afterRow: rect(12, 696, 366, 140),
			beforeEditor: rect(14, 722, 362, 68),
			afterEditor: rect(14, 698, 362, 92),
			wasExpanded: true,
			expanded: true,
		});
		assert.ok(grow);
		assert.equal(grow.duration, RESIZE_DURATION_MS);
		assert.equal(grow.shellRadius, null);
		assert.deepEqual(grow.rowHeight, { from: 116, to: 140 });
		assert.deepEqual(grow.editor, {
			dx: 0,
			dy: 24,
			rightClip: 0,
			bottomClip: 0,
			fromOpacity: 1,
		});

		const shrink = computeComposerTransition({
			beforeRow: rect(12, 696, 366, 140),
			afterRow: rect(12, 720, 366, 116),
			beforeEditor: rect(14, 698, 362, 92),
			afterEditor: rect(14, 722, 362, 68),
			wasExpanded: true,
			expanded: true,
		});
		assert.ok(shrink);
		assert.equal(shrink.duration, RESIZE_DURATION_MS);
		assert.equal(shrink.shellRadius, null);
		assert.deepEqual(shrink.rowHeight, { from: 140, to: 116 });
		assert.deepEqual(shrink.editor, {
			dx: 0,
			dy: -24,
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

	it("keeps empty mobile composer collapsed and keeps empty placeholder out of normal block flow", () => {
		const layoutSrc = readFileSync(new URL("../components/mobile-composer-layout.ts", import.meta.url), "utf8");
		assert.match(layoutSrc, /if \(value\.length > 0\)/, "fitEditor must skip expansion probe when value is empty");
		const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
		assert.match(
			css,
			/\[data-mobile-placeholder\]\[data-empty="true"\]\s*\{[^}]*position:\s*relative/,
			"empty placeholder host must be positioned for absolute ::before overlay",
		);
		assert.match(
			css,
			/\[data-mobile-placeholder\]\[data-empty="true"\]::before\s*\{[^}]*position:\s*absolute/,
			"empty placeholder ::before must stay out of contenteditable block flow",
		);
	});
});
