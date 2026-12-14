// telegram: the factory's single-user Telegram bot. The bot itself works the board with deterministic commands and
// buttons; this extension adds the agent's side — a tool to say something, and hooks that turn gate and deploy results
// into notifications for free (no model call).
import { join } from "node:path";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import { Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { fileSection } from "../section.ts";

export function telegramSendTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "telegram_send",
    description:
      "Send a short message to the engineer in Telegram through the factory bot. Reach for it when something needs the engineer's eyes outside the board: a blocker, a question about scope, a finished piece of work. Keep it short and factual.",
    parameters: Type.Object({
      text: Type.String({ description: "Plain text. Lead with the main point. The bot puts longer text behind a Details button." }),
    }),
    example: { text: "Ticket fix-login is merged; the MacBook was offline, so it waits in Pending Deploy." },
    execute: async (args) => {
      try {
        await deps.telegram.sendToOwner(args.text);
        return toolText("Sent to the engineer in Telegram.");
      } catch (err) {
        return toolError((err as Error).message, ["Ask the engineer to enable Telegram in Settings (telegram.enabled) and set TELEGRAM_BOT_TOKEN in the root .env."]);
      }
    },
  });
}

export function telegramExtension(deps: FactoryDeps): ExtensionEntry {
  return {
    extension: defineExtension({
      name: "telegram",
      tools: [telegramSendTool(deps)],
      sections: [fileSection("telegram", join(deps.config.harnessDir, "telegram", "prompt.md"), deps)],
      hooks: [
        hook(ToolTask, {
          // The engineer is told about gates and deploys without the agent spending a token on it.
          afterTool: async (call, result) => {
            if (result.isError) return undefined;
            const args = (call.arguments ?? {}) as { ticket_id?: unknown; summary?: unknown };
            const ticketId = typeof args.ticket_id === "string" ? args.ticket_id : undefined;
            if ((call.name === "kanban_ask_approval" || call.name === "kanban_ask_questions") && ticketId) {
              await deps.telegram.notifyAskApproval(ticketId);
            } else if (call.name === "kanban_merge_deploy" && ticketId) {
              await deps.telegram.notifyMergeDeploy(ticketId);
            } else if (call.name === "kanban_upstream_auto_deploy" && ticketId) {
              const summary = typeof args.summary === "string" ? args.summary : undefined;
              await deps.telegram.notifyUpstreamAutoDeploy(ticketId, summary);
            } else if (call.name === "kanban_deploy_pending") {
              await deps.telegram.notifyBoardDeploy();
            }
            return undefined;
          },
        }),
      ],
    }),
    title: "Telegram",
    description: "The single-user board bot: create tickets, read cards, approve and deploy from Telegram, plus gate and MacBook notifications.",
  };
}
