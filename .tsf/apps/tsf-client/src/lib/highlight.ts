// Syntax highlighting for code blocks in pages, agent replies and the system prompt view. highlight.js runs here in the
// app, so pages need no script for it. Token colors (.hljs-*) come from theme variables, in PAGE_KIT_CSS and app.css.
import hljs from "highlight.js/lib/common";

/** Highlight one block in place: by its language-* class, or detected when the guess is confident. */
function highlightBlock(el: Element) {
  const lang = [...el.classList].find((c) => c.startsWith("language-"))?.slice("language-".length);
  const text = el.textContent ?? "";
  const result = lang && hljs.getLanguage(lang) ? hljs.highlight(text, { language: lang, ignoreIllegals: true }) : hljs.highlightAuto(text);
  if (!lang && result.relevance < 3) return;
  el.innerHTML = result.value;
  el.classList.add("hljs");
}

/** Highlight every code block in an html string: `pre > code`, or a `pre` holding only text. Html without one comes back as is. */
export function highlightHtml(html: string): string {
  if (!html.includes("<pre")) return html;
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const blocks = [...doc.querySelectorAll("pre")].map((pre) => pre.querySelector(":scope > code") ?? (pre.children.length ? null : pre));
  if (!blocks.some(Boolean)) return html;
  for (const block of blocks) if (block && !block.classList.contains("hljs")) highlightBlock(block);
  return doc.body.innerHTML;
}

/** Highlight a code string in a known language, as html: tool definitions in Settings > Tools. */
export const highlightCode = (text: string, language: string): string => hljs.highlight(text, { language, ignoreIllegals: true }).value;
