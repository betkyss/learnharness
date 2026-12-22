// team_conversations: the conversations this member is in (the Lead sees all of them). List, read one in pages, rename
// it, mark it waiting or open, or close it with a one-line summary.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { ago, CONVERSATION_STATUSES, type Conversation } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { guarded, who } from "./common.ts";

const ACTIONS = ["list", "read", "rename", "wait", "reopen", "close", "archive", "unarchive"] as const;

export function conversationLine(deps: FactoryDeps, c: Conversation): string {
  const last = c.last ? ` Last: ${who(deps, c.last.from)} ${ago(c.last.at)}: ${c.last.text.replace(/\s+/g, " ").slice(0, 140)}` : "";
  return `${c.id} "${c.title}" ${c.status}${c.archivedAt ? " (archived)" : ""}, ${c.kind}, ${c.participants.map((p) => who(deps, p)).join(", ")}, ${c.messageCount} messages.${c.summary ? ` Summary: ${c.summary}` : ""}${last}`;
}

export function teamConversationsTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "team_conversations",
    description:
      "The team's conversations you are in (the Lead sees every one). list them (status filters; archived ones only with archived), read one's messages (newest page by default; after reads only messages newer than an id, limit and offset page back), rename one, mark it wait (waiting on someone) or reopen it, close it with a one-line summary of where it landed, or (the Lead) archive or unarchive it: archived ones leave the Lead's list.",
    parameters: Type.Object({
      action: StringEnum(ACTIONS, { description: "list, read, rename, wait, reopen or close." }),
      id: Type.Optional(Type.String({ description: "The conversation, C-n. Every action but list." })),
      status: Type.Optional(StringEnum(CONVERSATION_STATUSES, { description: "list: only open, waiting or done ones." })),
      title: Type.Optional(Type.String({ description: "rename: the new title." })),
      summary: Type.Optional(Type.String({ description: "close: one line on where it landed." })),
      after: Type.Optional(Type.String({ description: "read: only messages after this one (M-n)." })),
      limit: Type.Optional(Type.Integer({ description: "read: how many messages, newest first, up to 100. Default 20. list: how many conversations." })),
      offset: Type.Optional(Type.Integer({ description: "read: skip this many of the newest messages, to page back." })),
      archived: Type.Optional(Type.Boolean({ description: "list: include archived conversations." })),
    }),
    enums: { action: ACTIONS },
    replay: "safe",
    example: { action: "close", id: "C-3", summary: "Card form fixed and shipped; 10 users answered." },
    execute: async (args) =>
      guarded(() => {
        const me = deps.member.id;
        if (args.action === "list") {
          const list = deps.team.service.list({ viewer: me, status: args.status, limit: args.limit ?? 30, archived: args.archived ? "include" : "exclude" });
          if (!list.length) return toolText(args.status ? `No ${args.status} conversations you are in.` : "No conversations yet. team_send starts one.");
          return toolText([`${deps.team.service.openCount()} open across the team.`, ...list.map((c) => conversationLine(deps, c))].join("\n"));
        }
        if (!args.id) return toolError(`${args.action} needs the conversation id (C-n).`, ["team_conversations list shows them."]);
        if (args.action === "read") {
          const d = deps.team.service.read(args.id, { viewer: me, after: args.after, limit: args.limit, offset: args.offset });
          return toolText(
            [
              conversationLine(deps, d),
              ...(d.earlier ? [`${d.earlier} earlier messages not shown: read with offset ${(args.offset ?? 0) + d.messages.length} to page back.`] : []),
              ...d.messages.map(
                (m) =>
                  `${m.id} ${who(deps, m.from)} to ${m.to.map((t) => who(deps, t)).join(", ")}, ${ago(m.at)}:\n${m.text}${m.refs.length ? `\n  refs: ${m.refs.map((r) => `${r.member}:${r.item}`).join(", ")}` : ""}`,
              ),
            ].join("\n"),
          );
        }
        if (args.action === "archive" || args.action === "unarchive") {
          const c = deps.team.service.archive(args.id, args.action === "archive", me);
          return toolText(`${c.id} "${c.title}" is ${c.archivedAt ? "archived: out of the Lead's list" : "back in the Lead's list"}.`);
        }
        const change =
          args.action === "rename"
            ? { title: args.title ?? "" }
            : args.action === "wait"
              ? { status: "waiting" as const }
              : args.action === "reopen"
                ? { status: "open" as const }
                : { status: "done" as const, summary: args.summary ?? "" };
        const c = deps.team.service.update(args.id, change, me);
        return toolText(`${c.id} "${c.title}" is ${c.status}${c.summary ? `: ${c.summary}` : ""}.`);
      }),
  });
}
