// Agent text as safe HTML: marked for markdown, DOMPurify for safety, links open in a new tab, code blocks highlighted.
import DOMPurify from "dompurify";
import { marked } from "marked";
import { highlightHtml } from "./highlight";

marked.setOptions({ gfm: true, breaks: true });

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

export function markdown(text: string): string {
  return highlightHtml(DOMPurify.sanitize(marked.parse(text, { async: false }) as string));
}
