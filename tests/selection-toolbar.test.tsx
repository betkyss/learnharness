import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Quote } from "lucide-react";
import { SelectionToolbarButtons, resolveSelectionButtons } from "../components/selection-toolbar.tsx";
import { nativeSelectionAction, type SelectionAction } from "../components/selection-action-registry.ts";
import type { CapturedSelection } from "../components/selection-text.ts";

const capture = { viewport: {} as Element, messageId: "m", range: {} as Range, selector: { text: "x", start: 0, end: 1, prefix: "", suffix: "" } } satisfies CapturedSelection;
const action = (over: Partial<Parameters<typeof nativeSelectionAction>[0]> = {}) => nativeSelectionAction({
	id: "a", name: "A", ariaLabel: "Do A", icon: Quote, visible: () => true, onSelect: () => true, ...over,
});
const documentFor = (actions: SelectionAction[]) => parseHTML(`<html><body>${renderToStaticMarkup(<SelectionToolbarButtons buttons={resolveSelectionButtons(actions, capture)} onInvoke={() => {}} />)}</body></html>`).document;

describe("SelectionToolbarButtons", () => {
	it("shows one button per visible action and resolves each predicate once", () => {
		let checks = 0;
		const document = documentFor([action({ disabledLabel: () => { checks++; return null; } }), action({ id: "b", name: "B", visible: () => false })]);
		assert.deepEqual([...document.querySelectorAll("button")].map((b) => b.textContent), ["A"]);
		assert.equal(checks, 1);
	});

	it("renders a disabled action with its replacement label and accessible name", () => {
		const document = documentFor([action({ disabledLabel: () => "Shorten selection" })]);
		const button = document.querySelector("button")!;
		assert.equal(button.textContent, "Shorten selection");
		assert.equal(button.getAttribute("aria-label"), "Shorten selection");
		assert.ok(button.hasAttribute("disabled"));
	});

	it("renders trusted plugin SVG and busy state, with a fallback icon and name", () => {
		const document = documentFor([
			{ ...action(), key: "plugin/a/read/1", name: "Read aloud", ariaLabel: undefined, icon: '<svg data-read-icon="true" />', availability: () => ({ disabledLabel: null, busy: true }) },
			{ ...action(), key: "plugin/b/read/2", icon: undefined },
		]);
		const [busy, fallback] = [...document.querySelectorAll("button")];
		assert.equal(busy!.getAttribute("aria-label"), "Read aloud");
		assert.equal(busy!.getAttribute("aria-busy"), "true");
		assert.ok(busy!.hasAttribute("disabled") && busy!.querySelector("[data-read-icon]"));
		assert.ok(fallback!.querySelector("svg.lucide-puzzle"));
	});

	it("is opaque in dark mode too (the outline variant's dark fill is translucent)", () => {
		const document = documentFor([action()]);
		const classes = document.querySelector("button")!.getAttribute("class")!.split(/\s+/);
		assert.ok(classes.includes("dark:bg-popover"), classes.join(" "));
		assert.ok(!classes.includes("dark:bg-input/30"));
		assert.ok(!classes.includes("dark:hover:bg-input/50"));
	});
});

describe("native selection adapter", () => {
	it("reports done only when handled, and rechecks availability on admission", () => {
		assert.equal(action().invoke(capture), true);
		assert.equal(action({ onSelect: () => false }).invoke(capture), false);
		assert.equal(action({ disabledLabel: () => "no", onSelect: () => assert.fail("disabled") }).invoke(capture), false);
		assert.equal(action({ visible: () => false, onSelect: () => assert.fail("hidden") }).invoke(capture), false);
	});
});

describe("mobile touch tap reliability on SelectionToolbarButtons", () => {
	it("prevents selection loss, ignores drags/cancels, and fires a tap only once", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const globals = {
			React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true,
		};
		const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
		Object.assign(globalThis, globals);
		const root = createRoot(dom.document.getElementById("root")!);
		let calls = 0;
		try {
			await act(async () => {
				root.render(
					<SelectionToolbarButtons
						buttons={resolveSelectionButtons([action({ id: "cite", name: "Cite", onSelect: () => { calls++; return true; } })], capture)}
						onInvoke={entry => { entry.invoke(capture); }}
					/>,
				);
			});
			const btn = dom.document.querySelector("button")!;
			const touch = (type: string, x: number, y: number) => {
				const point = { clientX: x, clientY: y };
				const event = Object.assign(new dom.window.Event(type, { bubbles: true, cancelable: true }), {
					touches: type === "touchstart" ? [point] : [], changedTouches: [point],
				});
				btn.dispatchEvent(event);
				return event;
			};
			await act(async () => {
				touch("touchstart", 100, 200);
				touch("touchend", 130, 200);
				touch("touchstart", 100, 200);
				touch("touchcancel", 100, 200);
				touch("touchend", 100, 200);
				assert.equal(calls, 0, "neither a drag nor a cancelled tap invokes the action");
				const start = touch("touchstart", 100, 200);
				assert.equal(start.defaultPrevented, true, "non-passive touchstart prevents mobile selection loss");
				touch("touchend", 102, 201);
				assert.equal(calls, 1, "action fires from touchend itself");
				btn.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true }));
			});
			assert.equal(calls, 1, "trailing click never invokes the action a second time");
		} finally {
			await act(async () => root.unmount());
			for (const [k, d] of saved) {
				if (d) Object.defineProperty(globalThis, k, d);
				else Reflect.deleteProperty(globalThis, k);
			}
		}
	});
});
