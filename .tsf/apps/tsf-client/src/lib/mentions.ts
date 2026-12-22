// @mentions in a message box: typing @ opens a picker of the team's members and @all; Up, Down and Enter or Tab pick
// one, Esc closes. The Lead's conversation composer routes a message to who it mentions (the server reads the same
// mentions); in an agent's own message box a mention tells that agent who you mean. Messages show mentions in the
// mentioned member's accent.
import { computed, nextTick, ref, type Ref } from "vue";
import { ENGINEER, MENTION_ALL, engineerHandle, engineerName, mentionHandle, parseMentions } from "@tsf/shared";
import { team } from "./store";

export interface MentionOption {
  id: string;
  handle: string;
  label: string;
  detail: string;
  accent?: string;
}

/** The query right before the caret: "@mem" gives "mem". */
const QUERY = /(^|[\s([,])@([\w-]*)$/;

export function useMentions(box: Ref<HTMLTextAreaElement | undefined>, text: Ref<string>, exclude: () => string[] = () => []) {
  const query = ref<string>();
  const index = ref(0);
  const options = computed<MentionOption[]>(() => {
    if (query.value === undefined) return [];
    const q = query.value.toLowerCase();
    const members = (team.value?.members ?? []).filter((m) => !exclude().includes(m.id));
    const all: MentionOption = { id: MENTION_ALL, handle: "all", label: "@all", detail: "Everyone responds" };
    const list: MentionOption[] = [
      ...members.map((m) => ({
        id: m.id,
        handle: mentionHandle(m.role),
        label: `@${mentionHandle(m.role)}`,
        detail: [m.agentName, m.description].filter(Boolean).join(", "),
        accent: m.theme.accent,
      })),
      all,
    ];
    const names = new Map((team.value?.members ?? []).map((m) => [m.id, m.agentName.toLowerCase()]));
    return list.filter((o) => !q || o.handle.toLowerCase().startsWith(q) || o.id.startsWith(q) || !!names.get(o.id)?.startsWith(q));
  });
  const open = computed(() => options.value.length > 0);

  /** Read the word before the caret after every input and caret move. */
  function update() {
    const el = box.value;
    if (!el) return;
    const before = el.value.slice(0, el.selectionStart ?? el.value.length);
    const m = QUERY.exec(before);
    query.value = m && el.selectionStart === el.selectionEnd ? m[2] : undefined;
    index.value = 0;
  }

  function pick(option: MentionOption) {
    const el = box.value;
    if (!el) return;
    const caret = el.selectionStart ?? el.value.length;
    const before = el.value.slice(0, caret).replace(/@[\w-]*$/, `@${option.handle} `);
    text.value = before + el.value.slice(caret);
    query.value = undefined;
    void nextTick(() => {
      el.focus();
      el.selectionStart = el.selectionEnd = before.length;
    });
  }

  /** Keys the picker takes while it is open. True when it handled one. */
  function onKey(e: KeyboardEvent): boolean {
    if (!open.value || e.isComposing) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") index.value = (index.value + (e.key === "ArrowDown" ? 1 : -1) + options.value.length) % options.value.length;
    else if (e.key === "Enter" || e.key === "Tab") pick(options.value[index.value]);
    else if (e.key === "Escape") query.value = undefined;
    else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  return { options, open, index, update, pick, onKey, close: () => (query.value = undefined) };
}

/** The engineer's name wherever it stands in html (a prompt, a message), in their two colors. Text between tags only. */
export function highlightYou(html: string): string {
  const name = engineerName(team.value?.settings ?? {});
  if (!name) return html;
  const word = new RegExp(`(^|[^\\w@])(${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![\\w])`, "g");
  return html
    .split(/(<[^>]+>)/)
    .map((part) => (part.startsWith("<") ? part : part.replace(word, (_whole, lead: string, hit: string) => `${lead}<span class="you-name">${hit}</span>`)))
    .join("");
}

/** Message html with each mention wrapped in the mentioned member's accent, and the engineer's own in their two colors,
 * and their name where it stands without an @. Text between tags only. */
export function highlightMentions(html: string): string {
  return highlightYou(highlightTags(html));
}

function highlightTags(html: string): string {
  const members = (team.value?.members ?? []).map((m) => ({ id: m.id, role: m.role, agentName: m.agentName }));
  const you = new Set([ENGINEER, engineerHandle(team.value?.settings ?? {}).toLowerCase()]);
  return html
    .split(/(<[^>]+>)/)
    .map((part) =>
      part.startsWith("<")
        ? part
        : part.replace(/(^|[^\w@/.])@([A-Za-z0-9][\w-]*)/g, (whole, lead: string, word: string) => {
            // A member's handle is that member first: on a team with an Engineer, @Engineer is the agent, not you.
            const found = parseMentions(`@${word}`, members);
            const card = team.value?.members.find((m) => m.id === found.ids[0]);
            if (card) return `${lead}<span class="mention" style="--chip:${card.theme.accent}">@${word}</span>`;
            if (found.all) return `${lead}<span class="mention all">@${word}</span>`;
            return you.has(word.toLowerCase().replace(/-+$/, "")) ? `${lead}<span class="mention you">@${word}</span>` : whole;
          }),
    )
    .join("");
}
