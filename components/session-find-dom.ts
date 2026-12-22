import { findSessionTextMatches } from "@/src/core";

/** Only marked session surfaces enter Find. Offscreen scroller content counts;
 * hidden/unmounted sections do not. Never walk embedded documents or drafts.
 * Do NOT exclude aria-hidden globally: KaTeX's VISIBLE HTML uses it too. */
const EXCLUDED = [
	"script", "style", "noscript", "textarea", "input", "select", "iframe", "canvas", '[contenteditable="true"]',
	"title", "defs", "metadata", "desc", ".katex-mathml", ".sr-only", "[hidden]",
	// Match the lesson-only projection of offscreen rows. A trace, option key
	// or confidence label must not appear/disappear as rows enter the window.
	'[data-testid="tool-call-card"]', '[data-testid="live-tool-card"]', '[data-testid="answered-confidence"]',
	'[data-testid="plan-block-full"]', '[data-option-letter]', '[data-testid="tucked-explanation"] > button',
	'[data-testid="tucked-answer"] > button',
	"[data-session-find-exclude]", "[data-lh-menu]", '[role="menu"]', '[role="dialog"]', '[role="tooltip"]',
].join(",");

// A span maps a whole run of literal text to its DOM node. Only collapsed
// whitespace needs a non-linear end point (possibly in another inline node).
interface DisplaySpan {
	start: number; node: Text; offset: number;
	spaceEnd?: { node: Text; offset: number };
}
interface DisplayRun { text: string; spans: DisplaySpan[]; gap?: string }
export type FindHistory = ReadonlyMap<string, readonly string[]>;
export type FindHit = Range | string; // row id for a currently unmounted hit

/** Never retain DOM nodes in the lesson index. */
export function captureSearchText(row: HTMLElement): string[] {
	return displayRuns(row).map(run => run.text);
}

const BLOCK_DISPLAYS = new Set(["block", "flex", "grid", "list-item", "table", "table-row", "table-cell", "table-caption", "flow-root"]);

function styleOf(element: Element): CSSStyleDeclaration | null {
	const view = element.ownerDocument.defaultView;
	// Test DOMs (linkedom) may ship no CSS OM — degrade to attribute-only
	// visibility checks; real browsers always implement it.
	return typeof view?.getComputedStyle === "function" ? view.getComputedStyle(element) : null;
}

function hidden(element: Element, style: CSSStyleDeclaration | null): boolean {
	return element.matches(EXCLUDED)
		|| !!style && (style.display === "none" || style.visibility === "hidden"
			|| style.visibility === "collapse" || style.opacity === "0" || style.contentVisibility === "hidden");
}

function displayedRoot(root: Element): boolean {
	for (let element: Element | null = root; element; element = element.parentElement) {
		if (hidden(element, styleOf(element))) return false;
	}
	return true;
}

/** Preserve a source-point map while collapsing ordinary HTML whitespace.
 * This lets a phrase span inline markup, without concatenating separate cards
 * or paragraphs. Preformatted code/user text keeps its literal whitespace. */
function displayRuns(root: Element, history?: FindHistory): DisplayRun[] {
	const runs: DisplayRun[] = [];
	let text = "";
	let spans: DisplaySpan[] = [];
	const flush = () => {
		if (spans.at(-1)?.spaceEnd) {
			text = text.slice(0, -1);
			spans.pop();
		}
		if (text) runs.push({ text, spans });
		text = "";
		spans = [];
	};
	const append = (node: Text, whiteSpace: string) => {
		const data = node.data;
		const literal = (offset: number, end: number) => {
			if (offset === end) return;
			spans.push({ start: text.length, node, offset });
			text += data.slice(offset, end);
		};
		if (["pre", "pre-wrap", "break-spaces"].includes(whiteSpace)) return literal(0, data.length);
		let offset = 0;
		// Single spaces within a node already map linearly. Keep only the
		// leading/trailing ones separate so they can coalesce across tags.
		const whitespace = whiteSpace === "pre-line" ? /[\r\n]|[\t\f ]+/g : /^[\t\n\r\f ]+|[\t\n\r\f ]{2,}|[\t\n\r\f ]$|[\t\n\r\f]/g;
		for (let match; (match = whitespace.exec(data));) {
			literal(offset, match.index);
			offset = whitespace.lastIndex;
			if (whiteSpace === "pre-line" && /[\r\n]/.test(match[0])) { flush(); continue; }
			if (!text) continue;
			const last = spans.at(-1);
			if (last?.spaceEnd) last.spaceEnd = { node, offset };
			else {
				spans.push({ start: text.length, node, offset: match.index, spaceEnd: { node, offset } });
				text += " ";
			}
		}
		literal(offset, data.length);
	};
	const visit = (element: Element) => {
		const style = styleOf(element);
		if (hidden(element, style)) return;
		const gap = history && element.getAttribute("data-transcript-gap");
		if (gap) {
			flush();
			for (const text of history.get(gap) ?? []) runs.push({ text, spans: [], gap });
			return;
		}
		if (element.tagName === "BR") { flush(); return; }
		const block = !!style && BLOCK_DISPLAYS.has(style.display);
		// Without a CSS OM (test DOMs), the HTML defaults stand: only pre-family
		// tags keep literal whitespace.
		const whiteSpace = style?.whiteSpace ?? (element.matches("pre, listing, plaintext") ? "pre" : "normal");
		if (block) flush();
		for (const child of element.childNodes) {
			if (child.nodeType === 3) append(child as Text, whiteSpace);
			else if (child.nodeType === 1) visit(child as Element);
		}
		if (block) flush();
	};
	visit(root);
	flush();
	return runs;
}

/** Minimal AbstractRange stand-in for DOMs without live Range support
 *  (linkedom in tests). Real browsers always take document.createRange. */
class StaticRangeLike {
	startContainer: Node = null as unknown as Node;
	startOffset = 0;
	endContainer: Node = null as unknown as Node;
	endOffset = 0;
	setStart(node: Node, offset: number): void { this.startContainer = node; this.startOffset = offset; }
	setEnd(node: Node, offset: number): void { this.endContainer = node; this.endOffset = offset; }
	get collapsed(): boolean { return this.startContainer === this.endContainer && this.startOffset === this.endOffset; }
	toString(): string {
		const text = (node: Node) => (node.nodeType === 3 ? (node as Text).data : "");
		if (this.startContainer === this.endContainer) return text(this.startContainer).slice(this.startOffset, this.endOffset);
		// Cross-node: gather the document-order text between the boundaries.
		const texts: Text[] = [];
		const walk = (node: Node | null): void => {
			if (!node) return;
			if (node.nodeType === 3) texts.push(node as Text);
			for (const child of node.childNodes) walk(child);
		};
		walk(this.startContainer.ownerDocument);
		const start = texts.indexOf(this.startContainer as Text);
		const end = texts.indexOf(this.endContainer as Text);
		let out = text(this.startContainer).slice(this.startOffset);
		for (let i = start + 1; i < end && i >= 0; i++) out += texts[i]!.data;
		if (end >= 0) out += text(this.endContainer).slice(0, this.endOffset);
		return out;
	}
}

export function indexSessionDisplay(scope: HTMLElement, history?: FindHistory) {
	const roots = [
		...(scope.matches("[data-session-find-root]") ? [scope] : []),
		...scope.querySelectorAll<HTMLElement>("[data-session-find-root]"),
	];
	const marked = new Set<Element>(roots);
	const runs: DisplayRun[] = [];
	for (const root of roots) {
		// A nested marker must not double-count its text.
		const ancestor = root.parentElement?.closest("[data-session-find-root]");
		if ((ancestor && marked.has(ancestor)) || !displayedRoot(root)) continue;
		for (const run of displayRuns(root, history)) runs.push(run);
	}
	return (query: string): FindHit[] => {
		const ranges: FindHit[] = [];
		if (!query) return ranges;
		for (const { text, spans, gap } of runs) {
			let cursor = 0;
			const spanAt = (offset: number) => {
				while (cursor + 1 < spans.length && spans[cursor + 1]!.start <= offset) cursor++;
				return spans[cursor]!;
			};
			for (const match of findSessionTextMatches(text, query)) {
				if (gap) { ranges.push(gap); continue; }
				const start = spanAt(match.start);
				const end = spanAt(match.end - 1);
				const native = scope.ownerDocument.createRange?.();
				const range = typeof native?.setStart === "function" ? native : (new StaticRangeLike() as unknown as Range);
				range.setStart(start.node, start.offset + match.start - start.start);
				if (end.spaceEnd) range.setEnd(end.spaceEnd.node, end.spaceEnd.offset);
				else range.setEnd(end.node, end.offset + match.end - end.start);
				ranges.push(range);
			}
		}
		return ranges;
	};
}

export function sessionFindRanges(scope: HTMLElement, query: string): Range[] {
	return query ? indexSessionDisplay(scope)(query).filter(hit => typeof hit !== "string") : [];
}

/** Frozen boundary identity, rather than a mutable live Range, survives text
 * appends while Find is open. A re-render may replace nodes; then the caller
 * clamps the old index without pulling the reader to a different passage. */
export interface SessionRangeIdentity {
	start: Node; startOffset: number; end: Node; endOffset: number;
}
export function sessionRangeIdentity(range: Range): SessionRangeIdentity {
	return { start: range.startContainer, startOffset: range.startOffset, end: range.endContainer, endOffset: range.endOffset };
}
export function sameSessionRange(range: Range, identity: SessionRangeIdentity | null): boolean {
	return !!identity && range.startContainer === identity.start && range.startOffset === identity.startOffset
		&& range.endContainer === identity.end && range.endOffset === identity.endOffset;
}
