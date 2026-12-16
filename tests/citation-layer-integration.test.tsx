import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { CitationActionsContext, CitationChip } from "../components/citation-chip.tsx";
import { createCiteAction, type CitationEditTarget } from "../components/citation-actions.ts";
import { PathInput } from "../components/path-input.tsx";
import { readPathInput, readPathSelection, restorePathSelection } from "../components/path-input-dom.ts";
import { isInteractionScopeEligible } from "../components/plugin-input-focus.ts";
import { serializeCitation } from "../src/core/citations.ts";
import { CitationCommentPopover } from "../components/citation-comment-popover.tsx";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";

const citation = { version: 1 as const, chatId: "chat", messageId: "teacher", text: "A public quotation", start: 0, end: 18, prefix: "", suffix: "" };
async function fixture(run: (f: { controller: InteractionLayersController; dismissals(): number; escape(target?: HTMLElement): Promise<Event>; cover(): Promise<() => Promise<void>> }) => Promise<void>, comment: boolean | React.ReactElement = false) {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div><div id='composer' contenteditable='true'></div></body></html>");
	const selection = {
		anchorNode: null as Node | null, anchorOffset: 0, focusNode: null as Node | null, focusOffset: 0,
		get rangeCount() { return this.anchorNode ? 1 : 0; },
		setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
			Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset });
		},
	};
	Object.assign(dom.window, { getSelection: () => selection });
	Object.assign(dom.document, { getSelection: () => selection });
	const globals = { React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreModalDom = installModalDom(dom);
	let controller!: InteractionLayersController;
	let dismissals = 0;
	function Harness() {
		controller = useInteractionLayers();
		const [open, setOpen] = React.useState(true);
		if (typeof comment !== "boolean") return comment;
		return comment ? (open ? <CitationCommentPopover target={{ citation, start: 0, link: "", host: document.getElementById("composer")! }} transcript={null} composer={() => document.getElementById("composer")} onClose={() => { dismissals++; setOpen(false); }} onSend={() => {}} /> : null) : <CitationChip citation={citation} variant="transcript" />;
	}
	const root = createRoot(document.getElementById("root")!);
	try {
		await act(async () => root.render(<InteractionLayersProvider><Harness /></InteractionLayersProvider>));
		await run({ controller, dismissals: () => dismissals,
			async escape(target) {
				const event = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" });
				await act(async () => { controller.captureKeyDown(event as KeyboardEvent); (target ?? document).dispatchEvent(event); });
				return event;
			},
			async cover() {
				const covering = document.createElement("div"); document.body.append(covering);
				let retire!: () => void;
				await act(async () => { retire = controller.register({ id: "cover", kind: "modal", rootRef: { current: covering }, ownerId: null, onClose: () => "blocked" }); });
				await act(async () => covering.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })));
				assert.equal(dismissals, 0, "a covering modal's outside click cannot dismiss the underlying citation editor");
				return async () => { await act(async () => retire()); covering.remove(); };
			},
		});
	} finally {
		await act(async () => root.unmount()); restoreModalDom();
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
}

test("a citation comment popup respects the current Escape owner and survives keys targeting its covered field", async () => fixture(async f => {
	assert.equal(f.controller.getTopLayer()?.kind, "popup");
	assert.equal(document.querySelector("[data-testid='citation-comment-popover']")?.hasAttribute("data-lh-menu-options"), false);
	const area = document.querySelector<HTMLTextAreaElement>("textarea")!;
	const uncover = await f.cover();
	await f.escape(area);
	assert.equal(f.dismissals(), 0);
	await uncover();
	await f.escape();
	assert.equal(f.dismissals(), 1);
	assert.equal(document.querySelector("[data-testid='citation-comment-popover']"), null);
}, true));

test("the sent citation quote card has a real Escape owner; a covering modal cannot close it", async () => fixture(async f => {
	await act(async () => document.querySelector<HTMLButtonElement>("[data-testid='citation-chip'] button")!.click());
	assert.equal(f.controller.getTopLayer()?.kind, "popup");
	assert.ok(document.querySelector("[data-testid='citation-quote-card']"));
	assert.equal(document.querySelector("[data-testid='citation-quote-card']")?.hasAttribute("data-lh-menu-options"), false);
	const uncover = await f.cover();
	await f.escape();
	assert.ok(document.querySelector("[data-testid='citation-quote-card']"));
	await uncover();
	const escape = await f.escape();
	assert.equal(escape.defaultPrevented, true);
	assert.equal(document.querySelector("[data-testid='citation-quote-card']"), null);
	assert.equal(f.controller.getTopLayer(), null);
}));


test("Cite Save returns focus and the chip-end caret to the original thinking field; passive dismissal does not", async () => {
	const link = serializeCitation(citation);
	const saved = serializeCitation({ ...citation, comment: "A useful detail" });
	let sends = 0;
	const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
	function Fields() {
		const controller = useInteractionLayers();
		const original = React.useRef<HTMLDivElement>(null);
		const other = React.useRef<HTMLDivElement>(null);
		const [value, setValue] = React.useState("Left suffix");
		const [target, setTarget] = React.useState<CitationEditTarget | null>(null);
		return <CitationActionsContext.Provider value={{
			editComment: (edited, source) => setTarget({ citation: edited, link: source.link, start: source.start, host: source.host, input: original.current! }),
		}}>
			<PathInput ref={original} data-testid="original" value={value} onValueChange={setValue} />
			<PathInput ref={other} data-testid="other" value="Other draft" onValueChange={() => assert.fail("never target the fallback field")} />
			<button type="button" data-testid="cite" onClick={() => {
				const { text, start, end, prefix, suffix } = citation;
				const action = createCiteAction({ chatId: citation.chatId, composer: () => original.current, openEditor: setTarget });
				assert.ok(action.invoke({ messageId: citation.messageId, selector: { text, start, end, prefix, suffix }, viewport: document.body, range: document.createRange() }));
			}}>Cite</button>
			{target && <CitationCommentPopover target={target} transcript={null} composer={() => other.current}
				onClose={() => setTarget(null)} onSend={() => {
				assert.ok(isInteractionScopeEligible(original.current, controller), "send runs after retiring the popup");
				assert.equal(readPathInput(original.current!), `Left ${saved} suffix`);
				sends++;
			}} />}
		</CitationActionsContext.Provider>;
	}
	await fixture(async f => {
		const original = get("original"), other = get("other");
		const popup = () => get("citation-comment-popover");
		const area = () => popup()?.querySelector<HTMLTextAreaElement>("textarea")!;
		const click = async (target: HTMLElement) => { await act(async () => target.click()); };
		const press = async (target: HTMLElement, key: string, extra: Partial<KeyboardEvent> = {}) => {
			const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key, ...extra });
			await act(async () => { f.controller.captureKeyDown(event as KeyboardEvent); target.dispatchEvent(event); });
			assert.ok(event.defaultPrevented);
		};
		const edit = async () => click(original.querySelector<HTMLElement>('[aria-label="Add comment to citation"], [aria-label="Edit citation comment"]')!);
		const changeDraft = async (comment: string) => {
			await act(async () => {
				const textarea = area();
				const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
				setter.call(textarea, comment);
				// React's Node fixture uses its legacy change-event path.
				textarea.dispatchEvent(new window.Event("keyup", { bubbles: true }));
			});
		};
		original.focus();
		restorePathSelection(original, { anchor: 4, focus: 4 });
		await click(get("cite"));
		assert.equal(readPathInput(original), `Left ${link} suffix`);
		assert.equal(document.activeElement, area());
		await changeDraft("A useful detail");
		await click(popup().querySelector<HTMLButtonElement>("button:last-child")!);
		assert.equal(document.activeElement, original);
		assert.equal(readPathInput(original), `Left ${saved} suffix`);
		const caret = 6 + saved.length;
		assert.deepEqual(readPathSelection(original), { anchor: caret, focus: caret });
		assert.equal(f.controller.getTopLayer(), null);
		assert.equal(sends, 0, "plain Save never sends");

		await edit();
		await press(area(), "Enter");
		assert.equal(document.activeElement, original, "unchanged keyboard Save also restores the field");
		assert.deepEqual(readPathSelection(original), { anchor: caret, focus: caret });

		await edit();
		await changeDraft("Click-away draft");
		await act(async () => {
			other.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
			other.focus();
		});
		assert.ok(!popup());
		assert.equal(document.activeElement, other);
		assert.equal(readPathInput(original), `Left ${serializeCitation({ ...citation, comment: "Click-away draft" })} suffix`);

		await edit();
		await changeDraft("A useful detail");
		await press(area(), "Enter", { metaKey: true });
		assert.equal(sends, 1);
		assert.notEqual(document.activeElement, original, "Save and send never restores the old caret");
		assert.equal(readPathInput(other), "Other draft");
	}, <Fields />);
});
