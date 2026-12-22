// List providers (D6b): any member's list, read without knowing what it is. The switcher cards, team_members, team_read
// and the Lead's jobs all go through one. Each list kind registers its provider here: pages (Level 2 pages and
// folders) and conversations (the Lead's list). A Running Factory adds its own kind (kanban, support) next to them.
import { plainText, singular, type ListItem, type ListKind } from "@tsf/shared";
import type { FactoryDeps } from "./deps.ts";

export interface ListProvider {
  kind: ListKind;
  /** The list's plural name: Pages, Reports, Conversations. */
  label(): string;
  /** Items by status or kind, for a card and team_members. */
  counts(): Record<string, number>;
  total(): number;
  /** The newest items, for a card's preview. */
  preview(n: number): ListItem[];
  /** One item, with its body as plain text for the Lead to read. */
  read(id: string): (ListItem & { body?: string }) | undefined;
  search(q: string, limit?: number): ListItem[];
}

const BODY = 4000;

function pagesProvider(deps: FactoryDeps): ListProvider {
  const items = (): ListItem[] =>
    [...deps.pages.tree().pages]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((p) => ({ id: p.id, title: p.title, ...(p.tag ? { tag: p.tag } : {}), updatedAt: p.updatedAt }));
  return {
    kind: "pages",
    label: () => deps.settings.get().pages.label,
    counts: () => {
      const tree = deps.pages.tree();
      const label = deps.settings.get().pages.label.toLowerCase();
      return { [label]: tree.pages.length, ...(tree.folders.length ? { folders: tree.folders.length } : {}) };
    },
    total: () => deps.pages.tree().pages.length,
    preview: (n) => items().slice(0, n),
    read: (id) => {
      const page = deps.pages.get(id);
      if (!page) return undefined;
      if (deps.member.id === "analyst") return items().find(item => item.id === id);
      return {
        id: page.id,
        title: page.title,
        ...(page.tag ? { tag: page.tag } : {}),
        updatedAt: page.updatedAt,
        body: [page.headline, plainText(page.html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " "))]
          .filter(Boolean)
          .join("\n")
          .replace(/[ \t]+/g, " ")
          .slice(0, BODY),
      };
    },
    search: (q, limit = 10) => {
      const needle = q.trim().toLowerCase();
      return items()
        .filter((p) => p.title.toLowerCase().includes(needle) || (deps.member.id !== "analyst" && !!deps.pages.get(p.id)?.html.toLowerCase().includes(needle)))
        .slice(0, limit);
    },
  };
}

function conversationsProvider(deps: FactoryDeps): ListProvider {
  const team = () => deps.team.service;
  const item = (c: ReturnType<ReturnType<typeof team>["list"]>[number]): ListItem => ({ id: c.id, title: c.title, status: c.status, tag: c.kind, updatedAt: c.updatedAt });
  return {
    kind: "conversations",
    label: () => "Conversations",
    counts: () => {
      const all = team().list({ limit: 200 });
      return { open: all.filter((c) => c.status === "open").length, waiting: all.filter((c) => c.status === "waiting").length, done: all.filter((c) => c.status === "done").length };
    },
    total: () => team().list({ limit: 200 }).length,
    preview: (n) => team().list({ limit: Math.max(1, n) }).slice(0, n).map(item),
    read: (id) => {
      const c = team().get(id);
      if (!c) return undefined;
      const detail = team().read(id, { limit: 20 });
      const roles = deps.team.settings();
      const who = (m: string) => roles.members.find((x) => x.id === m)?.role ?? (m === "engineer" ? "Engineer" : m);
      return {
        ...item(c),
        body: [
          `${c.kind} conversation, ${c.participants.map(who).join(", ")}${c.summary ? `. Summary: ${c.summary}` : ""}`,
          ...detail.messages.map((m) => `${m.id} ${who(m.from)} to ${m.to.map(who).join(", ")}: ${m.text}`),
        ]
          .join("\n")
          .slice(0, BODY),
      };
    },
    search: (q, limit = 10) => team().list({ q, limit }).map(item),
  };
}

/** Every list kind with a provider. A member whose kind is missing here fails at boot. */
export const LIST_PROVIDERS: Partial<Record<ListKind, (deps: FactoryDeps) => ListProvider>> = {
  kanban: (deps) => {
    const items = (): ListItem[] => deps.tickets.list()
      .map(({ id, title, status, updatedAt }) => ({ id, title, status, updatedAt }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return {
      kind: "kanban", label: () => "Kanban",
      counts: () => {
        const counts: Record<string, number> = {};
        for (const { status } of items()) if (status) counts[status] = (counts[status] ?? 0) + 1;
        return counts;
      },
      total: () => items().length,
      preview: n => items().slice(0, n),
      read: id => items().find(i => i.id === id),
      search: (q, n = 10) => items().filter(i => (i.id + " " + i.title).toLowerCase().includes(q.toLowerCase())).slice(0, n),
    };
  },
  pages: pagesProvider,
  conversations: conversationsProvider,
};

export function listProvider(kind: ListKind, deps: FactoryDeps): ListProvider {
  const make = LIST_PROVIDERS[kind];
  if (!make)
    throw new Error(
      `Member ${deps.member.id}'s list is "${kind}", and no list provider is registered for it. Add one to LIST_PROVIDERS in src/factory/lists.ts (see .claude/skills/tsf/cookbooks/team.md).`,
    );
  return make(deps);
}

/** "3 pages", "2 open conversations": a card's count line. */
export const countLine = (provider: ListProvider): string =>
  Object.entries(provider.counts())
    .map(([k, n]) => `${n} ${n === 1 ? singular(k) : k}`)
    .join(", ");
