import { createMathPlugin } from "@streamdown/math";
import type { Element, Root } from "hast";
import type { Plugin, Transformer } from "unified";
import { NOBREAK_CLASS } from "./md-nobreak";

const math = createMathPlugin({ singleDollarTextMath: true });
type KatexOptions = { output?: "html"; errorColor?: string };
type File = Parameters<Transformer<Root>>[1];
type RenderKatex = (this: ThisParameterType<Plugin>, options: KatexOptions) => (tree: Root, file: File) => void;
// @streamdown/math supplies a [rehype-katex, options] tuple. Keep its
// parsing, error recovery and defaults, changing only the output format.
const [renderKatex, options] = math.rehypePlugin as [RenderKatex, KatexOptions];

function hasClass(node: Element, name: string): boolean {
	const classes = node.properties.className;
	return Array.isArray(classes) && classes.includes(name);
}

const htmlWithSource: Plugin<[], Root> = function () {
	const render = renderKatex.call(this, { ...options, output: "html" });
	return (tree, file) => {
		const sources: { parent: Root | Element; index: number; tex: string; glued: boolean }[] = [];
		const collect = (parent: Root | Element, glued = false) => {
			parent.children.forEach((node, index) => {
				if (node.type !== "element") return;
				// Display math is <pre><code class=language-math>; rehype-katex
				// swaps the whole <pre>. Inline math replaces just its own node.
				const token = node.tagName === "pre"
					? node.children.find((child): child is Element => child.type === "element" && child.tagName === "code" && hasClass(child, "language-math"))
					: node;
				if (token && (hasClass(token, "language-math") || hasClass(token, "math-inline") || hasClass(token, "math-display"))) {
					const tex = token.children.map((child) => child.type === "text" ? child.value : "").join("");
					sources.push({ parent, index, tex, glued });
				} else collect(node, glued || hasClass(node, NOBREAK_CLASS));
			});
		};
		collect(tree);
		// rehype-katex replaces each token with a single span in place. Reuse
		// that span rather than keeping a second tree just to recover the TeX.
		render(tree, file);
		for (const { parent, index, tex, glued } of sources) {
			const result = parent.children[index];
			if (result?.type !== "element") continue;
			// Plain numerals in prose share the body typeface and baseline.
			// Keep the TeX for citations, and leave display math in KaTeX.
			if (hasClass(result, "katex") && /^[+-]?\d+(?:[.,]\d+)?$/u.test(tex.trim())) {
				result.properties = { className: ["lh-inline-number"], dataTex: tex };
				result.children = [{ type: "text", value: tex.trim() }];
				continue;
			}
			const formula = hasClass(result, "katex-display")
				? result.children.find((child): child is Element => child.type === "element" && hasClass(child, "katex"))
				: result;
			if (!formula || !hasClass(formula, "katex")) continue;
			formula.properties.dataTex = tex;
			// Glue suppresses implicit breaks at atomic inline boundaries. Put
			// back just KaTeX's breaks between bases; never split a base or
			// insert characters that would change copied text/TeX.
			if (glued && formula === result) {
				const html = formula.children.find((child): child is Element => child.type === "element" && hasClass(child, "katex-html"));
				if (html) html.children = html.children.flatMap((child, i, siblings) => {
					const prev = siblings[i - 1];
					return child.type === "element" && hasClass(child, "katex-base") && prev?.type === "element" && hasClass(prev, "katex-base")
						? [{ type: "element", tagName: "wbr", properties: { className: ["lh-math-break"] }, children: [] }, child]
						: [child];
				});
			}
		}
	};
};

export const transcriptMath = { ...math, rehypePlugin: htmlWithSource };
