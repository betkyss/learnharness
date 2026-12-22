import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { guardTouchWordSelection } from "../components/touch-word-selection.ts";

function fixture(legacy = false) {
	const { document: doc, window: view } = parseHTML('<main><div class="lh-source-passage" data-source-message-id="a"><p>Сначала исполнитель.</p><p>Затем проверка.</p></div></main>');
	const viewport = doc.querySelector("main")!;
	const passage = doc.querySelector("div")!;
	const paragraph = doc.querySelector("p")!;
	const text = paragraph.firstChild!;
	const whole = passage.textContent!;
	let now = 0, selected = "", active = true;
	const selection = {
		get isCollapsed() { return !selected; }, rangeCount: 1,
		getRangeAt: () => ({ commonAncestorContainer: passage, toString: () => selected }),
		setBaseAndExtent(node: Node, from: number, end: Node, to: number) {
			assert.equal(node, text);
			assert.equal(end, text);
			selected = text.textContent!.slice(from, to);
		},
	};
	Object.defineProperty(doc, "defaultView", { value: { Element: view.Element, performance: { now: () => now }, getSelection: () => selection } });
	Object.assign(doc, {
		caretPositionFromPoint: legacy ? undefined : () => ({ offsetNode: text, offset: 12 }),
		caretRangeFromPoint: () => ({ startContainer: text, startOffset: 19 }),
		createRange: () => ({
			setStart(this: Range, _: Node, offset: number) { Object.assign(this, { startOffset: offset }); },
			setEnd(this: Range, _: Node, offset: number) { Object.assign(this, { endOffset: offset }); },
			getClientRects: () => [{ left: 20, right: 90, top: 0, bottom: 20 }],
		}),
	});
	const release = guardTouchWordSelection(viewport, () => active);
	return {
		whole, release, deactivate() { active = false; },
		touch(type: string, time: number, x = 35) {
			now = time;
			paragraph.dispatchEvent(Object.assign(new view.Event(type, { bubbles: true }), { touches: [{ clientX: x, clientY: 12 }] }));
		},
		select(value = whole, time = 500) {
			now = time;
			selected = value;
			doc.dispatchEvent(new view.Event("selectionchange"));
			return selected;
		},
	};
}

it("corrects only the first whole reply at a long press, including the WebKit caret fallback", () => {
	for (const legacy of [false, true]) {
		const f = fixture(legacy);
		f.touch("touchstart", 0);
		f.touch("touchcancel", 450);
		assert.equal(f.select(), "исполнитель");
		assert.equal(f.select(), f.whole, "allow extending to the full reply");
		f.release();
	}
});

it("leaves partial selection, existing handles, taps, swipes, margins and inactive surfaces alone", () => {
	for (const scenario of ["partial", "handles", "tap", "swipe", "margin", "inactive", "released", "expired"]) {
		const f = fixture();
		if (scenario === "handles") f.select("Сначала", 0);
		f.touch("touchstart", 0, scenario === "margin" ? 100 : 35);
		if (scenario === "partial") assert.equal(f.select("Сначала исполнитель"), "Сначала исполнитель");
		if (scenario === "tap") f.touch("touchend", 90);
		if (scenario === "swipe") f.touch("touchmove", 310, 80);
		if (scenario === "inactive") f.deactivate();
		if (scenario === "released") f.release();
		assert.equal(f.select(f.whole, scenario === "expired" ? 3000 : 550), f.whole, scenario);
		f.release();
	}
});
