// team_send: post a team message. A new conversation takes a title and recipients; an existing one takes its id, and
// without recipients goes to everyone else in it. It returns at once: answers come back later as messages. A done
// conversation takes no more agent messages until one reopens it on purpose, so late chatter never undoes a close.
import { Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { TeamError } from "../../../src/team/settings.ts";
import { guarded, who } from "./common.ts";

export const refsSchema = Type.Optional(
  Type.Array(
    Type.Object({
      member: Type.String({ description: "The member whose list holds the item." }),
      item: Type.String({ description: "The item's id in that list: a page id, T-18, R-4, C-3." }),
      title: Type.Optional(Type.String()),
    }),
    { description: "Items in the team's lists the message points at." },
  ),
);

export function teamSendTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "team_send",
    description:
      'Post a team message to one, several or all members, or to the engineer. A new conversation needs a title and `to`; continue one with `conversation` (C-n), where `to` defaults to the sender of the message you are answering (the engineer reads the thread; an answer to the engineer wakes no agent). Name more members, or "all", only when they must act or decide: every recipient stops to read it, and everyone in the conversation can read the thread anyway. Returns the message id at once: never wait for an answer, it arrives later as a message from that member. Send only an answer, a result, a question or a blocker, never a bare acknowledgement. A done conversation takes no more messages: bring new work to it only after team_conversations reopen.',
    parameters: Type.Object({
      to: Type.Optional(
        Type.Union([Type.Array(Type.String()), Type.String()], {
          description: 'Member ids, "engineer", or "all". team_members lists them. In a conversation, leave it out to answer the sender of the message you are answering.',
        }),
      ),
      text: Type.String({ description: "The message, in markdown. Short: the result, the numbers, the ask." }),
      conversation: Type.Optional(Type.String({ description: "Continue this conversation (C-n). Leave out to start a new one." })),
      title: Type.Optional(Type.String({ description: "A new conversation's title: a few words for the task." })),
      refs: refsSchema,
    }),
    replay: "safe",
    example: { to: ["member-2"], title: "Card form on mobile", text: "Can you check how many mobile users reach the card step and stop there? Numbers for the last 28 days." },
    execute: async (args, api) =>
      guarded(() => {
        const to = typeof args.to === "string" ? args.to.split(",").map((t) => t.trim()) : args.to;
        const done = args.conversation ? deps.team.service.get(args.conversation) : undefined;
        if (done?.status === "done")
          throw new TeamError(
            `${done.id} is done${done.summary ? `: "${done.summary}"` : ""}. A late answer or acknowledgement needs no message. To bring new work to it, reopen it first (team_conversations reopen); otherwise start a new conversation.`,
          );
        const { conversation, message, delivered, duplicate } = deps.team.service.send({
          from: deps.member.id,
          to,
          text: args.text,
          conversationId: args.conversation,
          title: args.title,
          refs: args.refs,
          requestId: `tool:${deps.member.id}:${api.taskId}`,
        });
        return toolText(
          `${duplicate ? "Already sent" : "Sent"} ${message.id} to ${delivered.map((d) => who(deps, d)).join(", ")} in ${conversation.id} "${conversation.title}" (${conversation.messageCount} of ${deps.team.settings().communication.maxMessagesPerConversation} messages). Answers arrive as messages from them; do not wait.`,
          { conversation: conversation.id, message: message.id },
        );
      }, ["team_members lists the member ids.", "team_conversations list shows the open conversations."]),
  });
}
