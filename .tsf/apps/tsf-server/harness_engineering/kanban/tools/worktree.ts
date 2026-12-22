// kanban_worktree: create, inspect, diff or remove a ticket's isolated git worktree under .worktrees/<ticket-id>.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { createWorktree, removeWorktree, worktreeDiff, worktreeStatus } from "../../../src/factory/worktree.ts";

const ACTIONS = ["create", "status", "diff", "local_diff", "cleanup"] as const;

export function worktreeTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "kanban_worktree",
    description:
      "Manage a ticket's isolated git worktree under .worktrees/<ticket-id> on branch tsf/<ticket-id>. Always create a worktree before editing code.",
    parameters: Type.Object({
      action: StringEnum(ACTIONS, { description: "create, status, diff, local_diff (read the proposed main checkout commit), or cleanup." }),
      ticket_id: Type.String({ description: "Ticket id (kebab-case)." }),
      force: Type.Optional(Type.Boolean({ description: "cleanup: force removal even if unmerged." })),
    }),
    enums: { action: ACTIONS },
    example: { action: "create", ticket_id: "fix-mobile-scroll" },
    execute: async (args) => {
      try {
        const ticket = deps.tickets.get(args.ticket_id);
        if (!ticket) return toolError(`No ticket "${args.ticket_id}".`);
        const root = deps.config.paths.rootDir;
        if (ticket.status === "cancelled" && (args.action === "create" || args.action === "cleanup")) {
          return toolError("This ticket was cancelled. Leave its worktree and branch intact.");
        }
        if (ticket.gateKind === "command" && (ticket.gateStatus === "pending" || ticket.gateStatus === "running") &&
            (args.action === "cleanup" || args.action === "create")) {
          return toolError("Keep this worktree until the engineer's command request is settled.");
        }
        const base = deps.settings.get().kanban.baseBranch;

        if (args.action === "create") {
          const info = await createWorktree(root, base, ticket.id);
          deps.tickets.update(ticket.id, { worktree: info.path, branch: info.branch });
          return toolText(`Worktree ready: ${info.path}\nBranch: ${info.branch} (HEAD ${info.head?.slice(0, 9) ?? "?"})\nWork exclusively inside this directory.`);
        }
        if (args.action === "status") {
          const info = await worktreeStatus(root, ticket.id);
          if (!info.exists) return toolText(`No worktree at ${info.path}.`);
          return toolText(
            `Worktree: ${info.path}\nBranch: ${info.branch}\nHEAD: ${info.head}\nClean: ${info.clean ? "yes" : "no"}${info.statusShort ? `\n${info.statusShort}` : ""}`,
          );
        }
        if (args.action === "diff") {
          const { stat, diff } = await worktreeDiff(root, base, ticket.id);
          return toolText([stat || "(no committed diff vs base branch)", diff ? `\n${diff}` : ""].join(""));
        }
        if (args.action === "local_diff") {
          if (!ticket.localCommit) return toolError("This ticket has no local commit proposal.");
          return toolText(await deps.deploy.localDiff(ticket.id, ticket.localCommit.key));
        }
        await removeWorktree(root, ticket.id, args.force === true);
        deps.tickets.update(ticket.id, { worktree: null, branch: null });
        return toolText(`Cleaned up worktree and branch for ${ticket.id}.`);
      } catch (err) {
        return toolError((err as Error).message);
      }
    },
  });
}
