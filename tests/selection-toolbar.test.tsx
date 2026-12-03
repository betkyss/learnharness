import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Quote } from "lucide-react";
import { SelectionToolbarButtons, runSelectionAction, type SelectionAction } from "../components/selection-toolbar.tsx";
import type { CapturedSelection } from "../components/selection-text.ts";

const capture = { messageId: "m", range: {} as Range, selector: { text: "x", start: 0, end: 1, prefix: "", suffix: "" } } satisfies CapturedSelection;
const action = (over: Partial<SelectionAction>): SelectionAction => ({
	id: "a", label: "A", ariaLabel: "Do A", icon: Quote, visible: () => true, onSelect: () => true, ...over,
});
const documentFor = (node: React.ReactNode) => parseHTML(`<html><body>${renderToStaticMarkup(node)}</body></html>`).document;

describe("SelectionToolbarButtons", () => {
	it("shows one button per visible action", () => {
		const document = documentFor(<SelectionToolbarButtons capture={capture} actions={[action({}), action({ id: "b", label: "B", visible: () => false })]} onDone={() => {}} />);
		assert.deepEqual([...document.querySelectorAll("button")].map((b) => b.textContent), ["A"]);
	});

	it("renders a disabled action with its replacement label", () => {
		const document = documentFor(<SelectionToolbarButtons capture={capture} actions={[action({ disabledLabel: () => "Shorten selection" })]} onDone={() => {}} />);
		const button = document.querySelector("button")!;
		assert.equal(button.textContent, "Shorten selection");
		assert.ok(button.hasAttribute("disabled"));
	});
});

describe("toolbar button surface", () => {
	it("is opaque in dark mode too (the outline variant's dark fill is translucent)", () => {
		const document = documentFor(<SelectionToolbarButtons capture={capture} actions={[action({})]} onDone={() => {}} />);
		const classes = document.querySelector("button")!.getAttribute("class")!.split(/\s+/);
		assert.ok(classes.includes("dark:bg-popover"), classes.join(" "));
		assert.ok(!classes.includes("dark:bg-input/30"));
		assert.ok(!classes.includes("dark:hover:bg-input/50"));
	});
});

describe("runSelectionAction", () => {
	it("reports done only when the action handled the selection", () => {
		assert.equal(runSelectionAction(action({ onSelect: () => true }), capture), true);
		assert.equal(runSelectionAction(action({ onSelect: () => false }), capture), false);
		assert.equal(runSelectionAction(action({ disabledLabel: () => "no", onSelect: () => assert.fail("disabled") }), capture), false);
	});
});

describe("mobile touch tap reliability on SelectionToolbarButtons", () => {
	it("prevents selection loss on touchstart, fires action once on touchend, and deduplicates trailing click", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const globals = {
			React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true,
		};
		const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
		Object.assign(globalThis, globals);
		const root = createRoot(dom.document.getElementById("root")!);
		let calls = 0;
		let done = 0;
		try {
			await act(async () => {
				root.render(
					<SelectionToolbarButtons
						capture={capture}
						actions={[action({ id: "cite", label: "Cite", onSelect: () => { calls++; return true; } })]}
						onDone={() => { done++; }}
					/>,
				);
			});
			const btn = dom.document.querySelector("button")!;
			const start = Object.assign(new dom.window.Event("touchstart", { bubbles: true, cancelable: true }), {
				touches: [{ clientX: 100, clientY: 200 }],
				changedTouches: [{ clientX: 100, clientY: 200 }],
			});
			const end = Object.assign(new dom.window.Event("touchend", { bubbles: true, cancelable: true }), {
				touches: [],
				changedTouches: [{ clientX: 102, clientY: 201 }],
			});
			await act(async () => {
				btn.dispatchEvent(start);
				btn.dispatchEvent(end);
				// Trailing synthetic click must not double-invoke the action.
				btn.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true }));
			});
			assert.equal(start.defaultPrevented, true, "touchstart prevents iOS from clearing selection before tap completes");
			assert.equal(calls, 1, "action fires exactly once on touch tap");
			assert.equal(done, 1, "onDone fires once");
		} finally {
			await act(async () => root.unmount());
			for (const [k, d] of saved) {
				if (d) Object.defineProperty(globalThis, k, d);
				else Reflect.deleteProperty(globalThis, k);
			}
		}
	});
});
