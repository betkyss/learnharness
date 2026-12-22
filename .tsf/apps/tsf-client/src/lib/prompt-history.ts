// A message box's history: Up on the first line and Down on the last walk what you sent, as in a shell, with the draft
// you were writing waiting past the newest entry. What you sent, and what you cleared without sending, is kept in this
// browser under its own key: the agent's message box and the Lead's conversation composer each have one.
import { nextTick, type Ref } from "vue";

const MAX = 100;

export function usePromptHistory(key: string, text: Ref<string>, box: Ref<HTMLTextAreaElement | undefined>, afterRecall: () => void = () => {}) {
  const history: string[] = (() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(saved) ? saved.filter((entry): entry is string => typeof entry === "string") : [];
    } catch {
      return [];
    }
  })();
  /** Where Up and Down are: history.length is the draft being written. */
  let cursor = history.length;
  let draft = "";
  /** The fullest text since the box was last empty: what clearing it saves, not the last letter left. */
  let typed = "";

  function remember(entry: string) {
    const prompt = entry.trim();
    if (!prompt) return;
    const seen = history.lastIndexOf(prompt);
    if (seen >= 0) history.splice(seen, 1);
    history.push(prompt);
    if (history.length > MAX) history.splice(0, history.length - MAX);
    localStorage.setItem(key, JSON.stringify(history));
    cursor = history.length;
  }

  /** Step through the history; past the newest entry the draft comes back. False when there is nowhere to go. The caret
   * lands where the next press in the same direction keeps walking: the start going back, the end going forward. */
  function recall(step: -1 | 1): boolean {
    const next = cursor + step;
    if (next < 0 || next > history.length) return false;
    if (cursor === history.length) draft = text.value;
    cursor = next;
    text.value = cursor === history.length ? draft : history[cursor];
    typed = text.value;
    void nextTick(() => {
      afterRecall();
      const el = box.value;
      if (el) el.selectionStart = el.selectionEnd = step < 0 ? 0 : el.value.length;
    });
    return true;
  }

  return {
    /** Sent: it goes into the history. */
    sent(entry: string) {
      remember(entry);
      typed = "";
    },
    /** Typing makes the text the draft again; emptying the box saves what it held. Editing a recalled entry makes it the
     * draft, and the draft it replaces goes into the history, so Up still finds it. */
    onInput() {
      if (cursor !== history.length) {
        remember(draft);
        draft = "";
      }
      cursor = history.length;
      if (!text.value) {
        remember(typed);
        typed = "";
      } else if (text.value.length >= typed.length) typed = text.value;
    },
    /** Up on the first line and Down on the last walk the history. Anywhere else they move the caret. True when handled. */
    onKey(e: KeyboardEvent): boolean {
      const el = box.value;
      if (!el || e.isComposing || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || el.selectionStart !== el.selectionEnd) return false;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return false;
      const lines = caretLines(el);
      const handled = (e.key === "ArrowUp" && lines.first && recall(-1)) || (e.key === "ArrowDown" && lines.last && recall(1));
      if (handled) e.preventDefault();
      return handled;
    },
  };
}

/** Whether the caret is on the box's first or last line as shown, wrapped lines counted: a hidden copy of the box with
 * zero-width marks at the start, the caret and the end says which line each sits on. */
function caretLines(el: HTMLTextAreaElement): { first: boolean; last: boolean } {
  const style = getComputedStyle(el);
  const mirror = document.createElement("div");
  for (const key of ["fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "wordSpacing", "lineHeight", "textTransform", "textIndent", "tabSize"] as const)
    mirror.style[key] = style[key];
  Object.assign(mirror.style, {
    position: "absolute",
    visibility: "hidden",
    top: "0",
    left: "-9999px",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    width: `${el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)}px`,
  });
  const mark = () => Object.assign(document.createElement("span"), { textContent: "\u200b" });
  const [start, caret, end] = [mark(), mark(), mark()];
  mirror.append(start, el.value.slice(0, el.selectionStart), caret, el.value.slice(el.selectionStart), end);
  document.body.append(mirror);
  const lines = { first: Math.abs(caret.offsetTop - start.offsetTop) < 2, last: Math.abs(caret.offsetTop - end.offsetTop) < 2 };
  mirror.remove();
  return lines;
}
