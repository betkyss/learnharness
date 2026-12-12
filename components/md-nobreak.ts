import type { Element, ElementContent, Root, RootContent, Text } from "hast";

/**
 * Chrome may break a line on either side of an inline-block. Group inline
 * code/math and touching punctuation so they move between lines together
 * unless too wide for the column (then the group wraps internally).
 *
 * Runs in Streamdown's rehype list, after sanitize/harden and BEFORE
 * rehype-katex (the math plugin is appended after the list), so inline math
 * is still a `code.math-inline` element here; KaTeX renders it in place,
 * inside the wrapper. Inline = any `code` not inside `pre`.
 *
 * A link or emphasis holding only such a span counts as the span itself.
 *
 * Unicode punctuation and a following trend arrow stay with the span.
 * Letters never glue, so text without spaces (CJK) keeps wrapping normally.
 * Punctuation between two spans ("$a$,$b$") joins them into one group.
 */
export const NOBREAK_CLASS = "lh-nobreak";

const FOLLOWING_MARKS = /^(?:\p{P}*[ \t]*[↑↓]\p{P}*|\p{P}+)/u;
const TRAILING = /\p{P}+$/u;

/** Inline wrappers that may hold nothing but a span ("[`f`](url)",
 *  "**$x$**"): glued WHOLE, so no text ever moves into or out of a link. */
const WRAPPERS = new Set(["a", "strong", "em", "b", "i", "del", "s"]);

function isInlineCode(node: RootContent | ElementContent | undefined): node is Element {
	if (node?.type !== "element") return false;
	if (node.tagName === "code") return true;
	return WRAPPERS.has(node.tagName) && node.children.length === 1 && isInlineCode(node.children[0]);
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function codeElement(node: Element): Element {
	while (node.tagName !== "code") node = node.children[0] as Element;
	return node;
}

function isMathCode(node: Element): boolean {
	const classes = node.properties.className;
	return Array.isArray(classes) && classes.some(cls => cls === "math-inline" || cls === "language-math");
}

/** Leave edge graphemes in the group's no-wrap context; only the middle
 * can wrap. Keep a single <code> and exactly the original text for copy. */
function wrapCodeMiddle(node: Element) {
	const text = node.children[0];
	if (node.children.length !== 1 || text?.type !== "text" || !text.value) return;
	const segments = graphemes.segment(text.value);
	const start = segments.containing(0)!.segment.length;
	const end = segments.containing(text.value.length - 1)!.index;
	if (start >= end) return;
	node.children = [
		{ type: "text", value: text.value.slice(0, start) },
		{ type: "element", tagName: "span", properties: { className: ["lh-inline-code-middle"] }, children: [
			{ type: "text", value: text.value.slice(start, end) },
		] },
		{ type: "text", value: text.value.slice(end) },
	];
}

function glueChildren(parent: Root | Element) {
	const children = parent.children as ElementContent[];
	const out: ElementContent[] = [];
	for (let i = 0; i < children.length; i++) {
		const node = children[i]!;
		if (!isInlineCode(node)) {
			out.push(node);
			continue;
		}
		const group: ElementContent[] = [];
		// Leading punctuation: the end of the text just before the span.
		const prev = out.at(-1);
		if (prev?.type === "text") {
			const lead = TRAILING.exec(prev.value)?.[0];
			if (lead) {
				prev.value = prev.value.slice(0, -lead.length);
				if (!prev.value) out.pop();
				group.push({ type: "text", value: lead } satisfies Text);
			}
		}
		group.push(node);
		// Trailing punctuation; a text node made only of punctuation that
		// sits between two spans joins the next span into the same group.
		while (i + 1 < children.length) {
			const next = children[i + 1]!;
			if (next.type !== "text") break;
			const tail = FOLLOWING_MARKS.exec(next.value)?.[0];
			if (!tail) break;
			if (tail.length === next.value.length && isInlineCode(children[i + 2])) {
				group.push(next, children[i + 2]!);
				i += 2;
				continue;
			}
			group.push({ type: "text", value: tail });
			next.value = next.value.slice(tail.length);
			if (!next.value) i++;
			break;
		}
		if (group.length === 1) out.push(node);
		else {
			let math = false;
			for (const part of group) if (part.type === "element") {
				const code = codeElement(part);
				if (isMathCode(code)) math = true;
				else wrapCodeMiddle(code);
			}
			// One flex item exposes the first text baseline even if the group
			// becomes a scrollport. Contents still share ordinary inline lines.
			const children: ElementContent[] = math
				? [{ type: "element", tagName: "span", properties: { className: ["lh-nobreak-math-body"] }, children: group }]
				: group;
			out.push({ type: "element", tagName: "span", properties: { className: [NOBREAK_CLASS] }, children });
		}
	}
	parent.children = out;
}

function isGlue(node: Element): boolean {
	const cls = node.properties?.className;
	return Array.isArray(cls) && cls.includes(NOBREAK_CLASS);
}

function walk(node: Root | Element) {
	if (node.type === "element" && (node.tagName === "pre" || node.tagName === "code" || isGlue(node))) return;
	glueChildren(node);
	for (const child of node.children) if (child.type === "element") walk(child);
}

/** The rehype plugin (unified attacher). */
export function rehypeGluePunctuation() {
	return (tree: Root) => walk(tree);
}
