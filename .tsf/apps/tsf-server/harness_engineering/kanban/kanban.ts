// kanban: LearnHarness Kanban SDLC extension — tickets, worktrees, Playwright proofs, commit-pinned human gate,
// MacBook auto-deploy, and a guard hook that blocks writes outside .worktrees/<ticket-id>.
import { join } from "node:path";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { fileSection } from "../section.ts";
import { checkKanbanGuard } from "./guard.ts";
import { askApprovalTool, askCommandTool, askQuestionsTool, deployPendingTool, mergeDeployTool, upstreamAutoDeployTool } from "./tools/gate.ts";
import { screenshotTool } from "./tools/screenshot.ts";
import { kanbanSettingsTool } from "./tools/settings.ts";
import { ticketsTool } from "./tools/tickets.ts";
import { worktreeTool } from "./tools/worktree.ts";

export function kanbanExtension(deps: FactoryDeps): ExtensionEntry {
  return {
    extension: defineExtension({
      name: "kanban",
      tools: [
        ticketsTool(deps),
        worktreeTool(deps),
        askApprovalTool(deps),
        askQuestionsTool(deps),
        askCommandTool(deps),
        mergeDeployTool(deps),
        upstreamAutoDeployTool(deps),
        deployPendingTool(deps),
        screenshotTool(deps),
        kanbanSettingsTool(deps),
      ],
      sections: [fileSection("kanban", join(deps.config.harnessDir, "kanban", "prompt.md"), deps)],
      hooks: [
        hook(ToolTask, {
          beforeTool: (call) => {
            const block = checkKanbanGuard(call.name, (call.arguments ?? {}) as Record<string, unknown>, deps.config.paths.rootDir,
              id => deps.tickets.get(id)?.status === "cancelled");
            return block ? { block } : undefined;
          },
        }),
      ],
    }),
    title: "Kanban SDLC",
    description: "Tickets, worktrees, Playwright proof screenshots, commit-pinned Approve & MacBook deploy, and main-branch write guard.",
  };
}
