// Human gate and deploy tools: non-blocking kanban_ask_approval, commit-pinned kanban_merge_deploy, and
// kanban_deploy_pending for draining tickets queued while MacBook was offline.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { OPTION_ORIGINS } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { gitHead, worktreeStatus } from "../../../src/factory/worktree.ts";

export function askCommandTool(deps: FactoryDeps) {
  const directories = ["worktree", "root"] as const;
  return defineAppTool({
    name: "kanban_ask_command",
    description: "Propose one exact non-interactive Bash block for the engineer to run or decline in TSF or Telegram. Use instead of handing off a terminal command. Returns immediately without running anything. Never include secrets.",
    parameters: Type.Object({
      ticket_id: Type.String({ description: "Open ticket id." }),
      directory: StringEnum(directories, { description: "worktree for ticket changes, root only for a necessary operation in the factory checkout." }),
      purpose: Type.String({ description: "Why the operation is needed, in Russian." }),
      impact: Type.String({ description: "What will change and what could go wrong, in Russian." }),
      script: Type.String({ description: "Exact Bash script to run once on the factory host. No interactive input, secrets, merge, push or deploy." }),
    }),
    enums: { directory: directories },
    example: { ticket_id: "repair-installer", directory: "worktree", purpose: "Вернуть право запуска установщика", impact: "Меняет права файла в рабочей копии. Установка не запускается.", script: "chmod u+x .tsf/scripts/deploy.sh" },
    execute: async ({ ticket_id, ...input }) => {
      try {
        const ticket = await deps.commands.ask(ticket_id, input);
        deps.ui({ action: "focus", id: ticket.id });
        return toolText(`Command requested on ${ticket.id}. Nothing executed. Leave it in review and finish this turn. The server will report the decision and result.`);
      } catch (error) {
        return toolError((error as Error).message);
      }
    },
  });
}

export function askApprovalTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "kanban_ask_approval",
    description:
      "Request engineer approval to merge and deploy a ticket. Verifies the ticket's worktree is clean, pins the request to the branch's exact HEAD commit SHA, moves the ticket to Waiting for Human, and returns immediately without blocking.",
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
        deps.ui({ action: "toast", text: `Waiting for approval: ${updated.title}`, tone: "info" });
        return toolText(
          `Requested engineer approval on ticket ${updated.id} pinned to commit ${info.head.slice(0, 9)}. Moved to Waiting for Human. Do not wait; move on to other work or finish your turn.`,
        );
      } catch (err) {
        return toolError((err as Error).message);
      }
    },
  });
}

export function askQuestionsTool(deps: FactoryDeps) {
  const OptionSchema = Type.Object({
    id: Type.Optional(Type.String({ description: "Short stable option id (optional; defaults to o1, o2, ...)." })),
    label: Type.String({ description: "Concise option label shown as a selectable choice." }),
    origin: Type.Optional(StringEnum(OPTION_ORIGINS, {
      description: "For upstream-sync-* only, mark the implementation this choice mostly uses: upstream for incoming changes, fork for our existing logic. Omit for independent, evenly mixed or unclear choices. The UI supplies the badge.",
    })),
    description: Type.Optional(Type.String({ description: "Optional short trade-off or detail for this option." })),
  });
  const QuestionSchema = Type.Object({
    id: Type.Optional(Type.String({ description: "Short stable question id (optional; defaults to q1, q2, ...)." })),
    prompt: Type.String({ description: "Clear, specific question for the human (in the ticket's language; never include calendar dates)." }),
    options: Type.Array(OptionSchema, {
      minItems: 2,
      maxItems: 10,
      description: "Concrete selectable answer options (2-10). The UI and Telegram bot automatically add a Custom answer field per question, so do not add an 'Other' option.",
    }),
    multi_select: Type.Optional(Type.Boolean({ description: "Set true when the human may pick multiple options for this question." })),
  });

  return defineAppTool({
    name: "kanban_ask_questions",
    description:
      "Move any ticket to Waiting for Human with one or more structured questions and selectable answer options (the UI and Telegram bot add a Custom answer field to each question plus an optional final note). Use whenever requirements, UX, architecture, scope, or upstream-sync conflicts are ambiguous — never guess. Keeps Approve disabled until answered, verifies any existing worktree is clean, and returns immediately without blocking.",
    parameters: Type.Object({
      ticket_id: Type.String({ description: "Ticket id." }),
      summary: Type.Optional(
        Type.String({
          description: "Optional brief context shown above the questions (e.g. conflict summary or scope background). Never include calendar dates.",
        }),
      ),
      questions: Type.Array(QuestionSchema, {
        minItems: 1,
        maxItems: 12,
        description: "One or more structured questions, each with a clear prompt and 2-10 concrete options.",
      }),
    }),
    example: {
      ticket_id: "settings-redesign",
      summary: "Перед реализацией нужно уточнить два момента по UX.",
      questions: [
        {
          id: "layout",
          prompt: "Где показывать переключатель темы?",
          options: [
            { label: "В верхней панели", description: "Всегда под рукой в один клик" },
            { label: "В настройках", description: "Не загромождает верхнюю панель" },
          ],
        },
        {
          id: "targets",
          prompt: "На какие экраны применить обновление?",
          multi_select: true,
          options: [
            { label: "Веб-интерфейс" },
            { label: "Мобильная версия" },
          ],
        },
      ],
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
        const updated = deps.tickets.askGate(ticket.id, {
          question: args.summary ?? "",
          questions: args.questions,
          commit,
          kind: "question",
        });
        deps.ui({ action: "focus", id: updated.id });
        deps.ui({ action: "toast", text: `Waiting for answers: ${updated.title}`, tone: "info" });
        return toolText(
          `Posted ${updated.gate?.questions?.length ?? 1} structured question(s) on ticket ${updated.id} (moved to Waiting for Human with Approve disabled). Do not wait; move on to other work or finish your turn.`,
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
        if (res.status === "blocked") return toolText(res.message);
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
        if (res.status === "blocked") return toolText(res.message);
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
