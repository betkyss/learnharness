/**
 * Punctuation glue (components/md-nobreak.ts): inline code/math and the
 * punctuation touching them render inside one span.lh-nobreak, which the
 * session page moves as one unit. Static render through MessageResponse.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { MessageResponse } from "../components/ai-elements/message.tsx";

function groups(md: string) {
	const html = renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
	const { document } = parseHTML(`<div id="r">${html}</div>`);
	const root = document.getElementById("r")!;
	return {
		root,
		glued: [...root.querySelectorAll(".lh-nobreak")].map((g) => ({
			text: g.textContent,
			math: g.querySelectorAll(".katex").length,
			code: g.querySelectorAll("code").length,
		})),
	};
}

describe("punctuation glue", () => {
	it("glues trailing punctuation to inline math (rendered by KaTeX inside the group)", () => {
		const { glued, root } = groups("for a function $f$, the slope.");
		assert.equal(glued.length, 1);
		assert.equal(glued[0]!.math, 1);
		assert.ok(glued[0]!.text!.endsWith(","));
		assert.ok(root.textContent!.includes(" the slope."), "the rest of the sentence stays outside");
	});

	it("glues leading and trailing punctuation to inline code", () => {
		const { glued } = groups("call it (`foo()`). Next");
		assert.deepEqual(glued, [{ text: "(foo())." , math: 0, code: 1 }]);
	});

	it("joins spans separated only by punctuation into one group", () => {
		const { glued } = groups("pairs $a$,$b$; done");
		assert.equal(glued.length, 1);
		assert.equal(glued[0]!.math, 2);
		assert.ok(glued[0]!.text!.endsWith(";"));
	});

	it("keeps trend arrows beside their labels and preserves the sentence", () => {
		const { glued, root } = groups("Объём (`size` ↑), попытки (`attempts` ↓).");
		assert.deepEqual(glued.map(group => group.text), ["(size ↑),", "(attempts ↓)."]);
		assert.equal(root.textContent, "Объём (size ↑), попытки (attempts ↓).");
	});

	it("leaves spans with no touching punctuation, letters and code blocks alone", () => {
		assert.equal(groups("a $x$ b and `y` c").glued.length, 0);
		assert.equal(groups("中文`代码`中文").glued.length, 0, "letters (CJK) never glue: the text keeps wrapping");
		assert.equal(groups("```js\nf(x),\n```").glued.length, 0);
		assert.equal(groups("$$\nx,\n$$").glued.length, 0, "display math is not inline");
	});

	it("a link holding only code glues WHOLE: no text moves into or out of the link", () => {
		const { glued, root } = groups("see [`foo()`](https://example.com/x), then");
		assert.equal(glued.length, 1);
		const group = root.querySelector(".lh-nobreak")!;
		// (Streamdown renders links as its link-safety button.)
		const link = group.querySelector('[data-streamdown="link"]')!;
		assert.ok(link, "the link itself is inside the group");
		assert.equal(link.textContent, "foo()", "the link's text is exactly its code");
		assert.ok(group.textContent!.endsWith(","), "the comma rides beside the link, outside it");
		// A link with more than the span is not a unit: nothing is pulled in.
		const mixed = groups("see [the `foo()` call](https://example.com/x), then").root;
		assert.equal(mixed.querySelector('[data-streamdown="link"]')!.textContent, "the foo() call");
		assert.equal(mixed.querySelector('.lh-nobreak [data-streamdown="link"]'), null);
	});

	it("keeps math breaks between bases without adding characters to copied text", () => {
		const tex = String.raw`x_i^2 + y = z`;
		const bare = groups(`Use $${tex}$ here`).root.querySelector(".katex")!;
		const grouped = groups(`Use ($${tex}$ ↑), here`).root.querySelector(".lh-nobreak")!;
		const math = grouped.querySelector(".katex")!;
		assert.equal(math.getAttribute("data-tex"), tex);
		assert.equal(math.textContent, bare.textContent);
		assert.ok(math.querySelector(".msupsub"), "both scripts stay in the rendered expression");
		assert.ok(grouped.textContent?.endsWith(" ↑),"));
		assert.deepEqual([...math.querySelector(".katex-html")!.children].map(el => el.tagName),
			["SPAN", "WBR", "SPAN", "WBR", "SPAN"]);
		assert.equal(bare.querySelector("wbr"), null);
		assert.equal(groups("Use ($x_i^2$), here").root.querySelector("wbr"), null);
	});

	it("only the outer formula box may scroll; no code, preview, or display math matches it", () => {
		const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
		const selector = css.match(/\/\* Keep KaTeX bases[^]*?\*\/\s*([^{}]+)\{[^}]*overflow-x: auto;/)?.[1]?.trim();
		assert.ok(selector);
		const matched = (md: string, preview = false) => {
			const { root } = groups(md);
			root.setAttribute("data-session-surface", "");
			if (preview) root.firstElementChild!.setAttribute("data-question-preview", "");
			return [...root.querySelectorAll(selector)].map((el) => el.className);
		};
		assert.deepEqual(matched("Use $x$ here"), ["katex"]);
		assert.deepEqual(matched("Use ($x$), here"), ["lh-nobreak"]);
		assert.deepEqual(matched("Use (**$x$**), here"), ["lh-nobreak"]);
		assert.deepEqual(matched("Use ($x + y = z$), here"), ["lh-nobreak"]);
		assert.deepEqual(matched("Use $x$,`y` here"), ["lh-nobreak"]);
		assert.deepEqual(matched("Use (`x`), here"), []);
		assert.deepEqual(matched("$$\nx\n$$"), []);
		assert.deepEqual(matched("Use ($x$), here", true), []);
	});

	it("preserves code text and keeps whole edge graphemes outside the wrapping middle", () => {
		const { root, glued } = groups("Metrics (`👩‍🔬ab é`) ↑, next");
		const code = root.querySelector("code")!;
		assert.equal(code.querySelector(".lh-inline-code-middle")?.textContent, "ab ");
		assert.equal(code.textContent, "👩‍🔬ab é");
		assert.deepEqual(glued, [{ text: "(👩‍🔬ab é) ↑,", math: 0, code: 1 }]);
	});

	it("CJK punctuation glues like Latin", () => {
		const { glued } = groups("用`map`，然后");
		assert.equal(glued.length, 1);
		assert.ok(glued[0]!.text!.endsWith("，"));
	});
});
