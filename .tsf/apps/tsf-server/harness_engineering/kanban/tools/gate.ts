// Human gate and deploy tools: non-blocking kanban_ask_approval, commit-pinned kanban_merge_deploy, and
// kanban_deploy_pending for draining tickets queued while MacBook was offline.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { gitHead, worktreeStatus } from "../../../src/factory/worktree.ts";

export function askApprovalTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "kanban_ask_approval",
    description:
      "Request engineer approval to merge and deploy a ticket. Verifies the ticket's worktree is clean, pins the request to the branch's exact HEAD commit SHA, moves the ticket to Review, and returns immediately without blocking.",
    parameters: Type.Object({
      ticket_id: Type.String({ description: "Ticket id." }),
      question: Type.String({ description: "Short summary of what changed, checks passed, and what you are asking to merge & deploy." }),
    }),
    example: { ticket_id: "fix-mobile-scroll", question: "Ready to merge to main-fork and deploy to MacBook? typecheck, lint, test green + UI screenshot attached." },
    execute: async (args) => {
      try {
        const ticket = deps.tickets.get(args.ticket_id);
        if (!ticket) return toolError(`No ticket "${args.ticket_id}".`);
        const info = await worktreeStatus(deps.config.paths.rootDir, ticket.id);
        if (!info.exists || !info.head) {
          return toolError(`Ticket "${ticket.id}" has no worktree yet. Create one with kanban_worktree and commit your changes first.`);
        }
        if (!info.clean) {
          return toolError(`Worktree ${info.path} has uncommitted changes. Commit or discard them before requesting approval:\n${info.statusShort}`);
        }
        const updated = deps.tickets.askGate(ticket.id, { question: args.question, commit: info.head });
        deps.ui({ action: "focus", id: updated.id });
        deps.ui({ action: "toast", text: `Review ready: ${updated.title}`, tone: "info" });
        return toolText(
          `Requested engineer approval on ticket ${updated.id} pinned to commit ${info.head.slice(0, 9)}. Moved to Review. Do not wait; move on to other work or finish your turn.`,
        );
      } catch (err) {
        return toolError((err as Error).message);
      }
    },
  });
}

export function askQuestionsTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "kanban_ask_questions",
    description:
      "Pause a ticket in Review to ask the developer numbered conflict/design questions before merging. Unlike kanban_ask_approval, this hides and blocks Approve so an unresolved branch can never be merged by accident. Keeps the worktree clean (run git merge --abort first if needed) and returns immediately without blocking.",
    parameters: Type.Object({
      ticket_id: Type.String({ description: "Ticket id." }),
      questions: Type.String({
        description: "Clear conflict/overlap summary and numbered questions (Q1, Q2, ...) for the developer. Never include calendar dates.",
      }),
    }),
    example: {
      ticket_id: "upstream-sync-f3622a8",
      questions: "Upstream changed X which overlaps with fork feature Y.\nQ1: Keep fork Y or switch to upstream X?",
    },
    execute: async (args) => {
      try {
        const ticket = deps.tickets.get(args.ticket_id);
        if (!ticket) return toolError(`No ticket "${args.ticket_id}".`);
        const info = await worktreeStatus(deps.config.paths.rootDir, ticket.id);
        if (info.exists && !info.clean) {
          return toolError(
            `Worktree ${info.path} has uncommitted changes or unresolved conflict markers. Run git merge --abort (or commit clean state) before asking questions:\n${info.statusShort}`,
          );
        }
        const commit = info.head ?? (await gitHead(deps.config.paths.rootDir));
        const updated = deps.tickets.askGate(ticket.id, { question: args.questions, commit, kind: "question" });
        deps.ui({ action: "focus", id: updated.id });
        deps.ui({ action: "toast", text: `Questions waiting: ${updated.title}`, tone: "info" });
        return toolText(
          `Posted developer questions on ticket ${updated.id} (paused in Review with Approve disabled). Do not wait; finish your turn and resume when the developer replies.`,
        );
      } catch (err) {
        return toolError((err as Error).message);
      }
    },
  });
}

export function upstreamAutoDeployTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "kanban_upstream_auto_deploy",
    description:
      "Auto-merge and deploy a verified upstream-sync-* ticket without waiting for Approve. Strictly refused for non-upstream tickets or branches that do not contain upstream_commit. Merges into baseBranch, pushes to origin, builds LearnHarness.app, and deploys to MacBook (or queues in pending_deploy if MacBook is offline).",
    parameters: Type.Object({
      ticket_id: Type.String({ description: "Upstream sync ticket id (must start with upstream-sync-)." }),
      upstream_commit: Type.String({ description: "Exact upstream commit SHA that was merged into the ticket branch." }),
      summary: Type.String({
        description: "Short Russian summary of upstream changes merged and any fork duplicates retired (no calendar dates), sent to Telegram.",
      }),
    }),
    example: {
      ticket_id: "upstream-sync-f3622a8",
      upstream_commit: "f3622a8241afacf7a270d37b13dc5752647fc15c",
      summary: "Слито 3 коммита upstream: фикс стриминга и редактора. Все проверки зелёные.",
    },
    execute: async (args) => {
      try {
        const res = await deps.deploy.autoMergeAndDeployUpstream(args.ticket_id, {
          upstreamCommit: args.upstream_commit,
          summary: args.summary,
        });
        deps.ui({
          action: "toast",
          text: res.status === "deployed" ? `Upstream synced and deployed (${args.ticket_id})` : `Upstream merged, waiting for MacBook (${args.ticket_id})`,
          tone: res.status === "deployed" ? "ok" : "warn",
        });
        return toolText(res.message);
      } catch (err) {
        return toolError((err as Error).message);
      }
    },
  });
}

export function mergeDeployTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "kanban_merge_deploy",
    description:
      "Merge an approved ticket's pinned commit into baseBranch, push to origin, build LearnHarness.app, and deploy to MacBook. Refuses unless the engineer approved the exact current branch commit. If MacBook is offline, merge/push/build stay intact and the ticket moves to pending_deploy.",
    parameters: Type.Object({
      ticket_id: Type.String({ description: "Approved ticket id." }),
    }),
    example: { ticket_id: "fix-mobile-scroll" },
    execute: async (args) => {
      try {
        const res = await deps.deploy.mergeAndDeploy(args.ticket_id);
        deps.ui({
          action: "toast",
          text: res.status === "deployed" ? `Deployed ${args.ticket_id} to MacBook` : `Merged ${args.ticket_id}, waiting for MacBook`,
          tone: res.status === "deployed" ? "ok" : "warn",
        });
        return toolText(res.message);
      } catch (err) {
        return toolError((err as Error).message);
      }
    },
  });
}

export function deployPendingTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "kanban_deploy_pending",
    description:
      "Check MacBook reachability or deploy the latest LearnHarness.app build to MacBook and mark all pending_deploy tickets as done.",
    parameters: Type.Object({
      action: Type.Optional(StringEnum(["deploy", "probe"] as const, { description: "deploy (default) or probe reachability only." })),
      force_rebuild: Type.Optional(Type.Boolean({ description: "Rebuild LearnHarness.app even if dist matches HEAD." })),
    }),
    example: { action: "deploy" },
    execute: async (args) => {
      try {
        if (args.action === "probe") {
          const st = await deps.deploy.probe();
          return toolText(`MacBook (${st.host}): ${st.reachable ? "online" : "offline"}, pending_deploy: ${st.pendingCount}.`);
        }
        const res = await deps.deploy.deployPending({ forceRebuild: args.force_rebuild === true });
        if (res.status === "deployed") {
          deps.ui({ action: "toast", text: `Deployed ${res.deployedTicketIds.length || 1} update(s) to MacBook`, tone: "ok" });
        }
        return toolText(res.message);
      } catch (err) {
        return toolError((err as Error).message);
      }
    },
  });
}
