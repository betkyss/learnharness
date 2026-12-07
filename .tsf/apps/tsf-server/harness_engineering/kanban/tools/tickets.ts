// kanban_tickets: CRUD for tickets, plan subtasks, notes and proofs — parity with the Kanban Board & Ticket UI.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { TICKET_PRIORITIES, TICKET_STATUSES, type Ticket } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { IMAGE_FILE, imagesDir } from "../../../src/images/index.ts";

const ACTIONS = [
  "list",
  "get",
  "create",
  "update",
  "set_plan",
  "toggle_subtask",
  "add_note",
  "attach_proof",
  "delete_proof",
  "delete",
] as const;

function formatTicket(t: Ticket): string {
  const lines = [
    `Ticket ${t.id}: ${t.title}`,
    `status: ${t.status}  priority: ${t.priority}${t.branch ? `  branch: ${t.branch}` : ""}${t.worktree ? `  worktree: ${t.worktree}` : ""}`,
  ];
  if (t.mergedCommit) lines.push(`mergedCommit: ${t.mergedCommit}`);
  if (t.deployedCommit) lines.push(`deployedCommit: ${t.deployedCommit}`);
  if (t.deployError) lines.push(`deployError: ${t.deployError}`);
  if (t.gate) {
    lines.push(
      `gate: ${t.gate.status} on ${t.gate.commit.slice(0, 9)} — ${t.gate.question}${t.gate.note ? ` (note: ${t.gate.note})` : ""}`,
    );
  }
  if (t.description) lines.push("", "## Spec", t.description);
  if (t.plan.length) {
    lines.push("", `## Plan (${t.planDone}/${t.planTotal})`, ...t.plan.map((s) => `- [${s.done ? "x" : " "}] (${s.id}) ${s.text}`));
  }
  if (t.proofs.length) {
    lines.push("", `## Proofs (${t.proofs.length})`, ...t.proofs.map((p) => `- (${p.id}) ${p.url} ${p.caption || p.file}`));
  }
  if (t.notes.length) {
    lines.push("", "## Notes (latest 10)", ...t.notes.slice(-10).map((n) => `- [${n.by}] ${n.text}`));
  }
  return lines.join("\n");
}

export function ticketsTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "kanban_tickets",
    description:
      "Manage tickets on the Kanban board: list, get, create, update fields/status, set_plan (subtask checklist), toggle_subtask, add_note, attach_proof, delete_proof, or delete. Note: human gate answers (Approve / Needs work) are engineer-only.",
    parameters: Type.Object({
      action: StringEnum(ACTIONS, { description: "Operation to perform." }),
      id: Type.Optional(Type.String({ description: "Ticket id (kebab-case)." })),
      title: Type.Optional(Type.String({ description: "Ticket title." })),
      description: Type.Optional(Type.String({ description: "Markdown spec and Done When criteria." })),
      status: Type.Optional(StringEnum(TICKET_STATUSES, { description: "Ticket column status." })),
      priority: Type.Optional(StringEnum(TICKET_PRIORITIES, { description: "Ticket priority." })),
      subtasks: Type.Optional(
        Type.Array(
          Type.Object({
            id: Type.Optional(Type.String()),
            text: Type.String(),
            done: Type.Optional(Type.Boolean()),
          }),
          { description: "set_plan / create: checklist items." },
        ),
      ),
      subtask_id: Type.Optional(Type.String({ description: "toggle_subtask: subtask id." })),
      done: Type.Optional(Type.Boolean({ description: "toggle_subtask: checked state (default toggles)." })),
      note: Type.Optional(Type.String({ description: "add_note: progress or verification summary." })),
      file: Type.Optional(Type.String({ description: "attach_proof: image file name in .data/images/." })),
      caption: Type.Optional(Type.String({ description: "attach_proof: short caption describing the screenshot." })),
      proof_id: Type.Optional(Type.String({ description: "delete_proof: proof id to remove." })),
    }),
    enums: { action: ACTIONS, status: TICKET_STATUSES, priority: TICKET_PRIORITIES },
    example: { action: "list" },
    execute: async (args) => {
      try {
        if (args.action === "list") {
          const items = deps.tickets.list();
          if (!items.length) return toolText("No tickets on the board.");
          return toolText(
            items
              .map(
                (t) =>
                  `- ${t.id} [${t.status}] (${t.priority}) "${t.title}" plan:${t.planDone}/${t.planTotal} proofs:${t.proofCount}${t.gateStatus ? ` gate:${t.gateStatus}` : ""}${t.mergedCommit ? ` merged:${t.mergedCommit.slice(0, 7)}` : ""}`,
              )
              .join("\n"),
          );
        }
        if (args.action === "get") {
          if (!args.id) return toolError("get needs id.");
          const t = deps.tickets.get(args.id);
          if (!t) return toolError(`No ticket "${args.id}".`);
          return toolText(formatTicket(t));
        }
        if (args.action === "create") {
          const t = deps.tickets.create({
            id: args.id,
            title: args.title ?? "",
            description: args.description,
            status: args.status,
            priority: args.priority,
            plan: args.subtasks,
          });
          deps.ui({ action: "focus", id: t.id });
          return toolText(`Created ticket ${t.id} (${t.status}).`);
        }
        if (!args.id) return toolError(`${args.action} needs id.`);

        if (args.action === "update") {
          if (args.status === "done" || args.status === "pending_deploy") {
            return toolError(
              `Do not move tickets directly to "${args.status}". Use kanban_ask_approval then kanban_merge_deploy / kanban_deploy_pending.`,
            );
          }
          const t = deps.tickets.update(args.id, {
            title: args.title,
            description: args.description,
            status: args.status,
            priority: args.priority,
            plan: args.subtasks,
          });
          return toolText(`Updated ${t.id} (${t.status}, ${t.priority}).`);
        }
        if (args.action === "set_plan") {
          if (!args.subtasks?.length) return toolError("set_plan needs subtasks.");
          const t = deps.tickets.update(args.id, { plan: args.subtasks });
          return toolText(`Saved ${t.planTotal} subtasks on ${t.id}.`);
        }
        if (args.action === "toggle_subtask") {
          const cur = deps.tickets.get(args.id);
          if (!cur) return toolError(`No ticket "${args.id}".`);
          if (!args.subtask_id) return toolError("toggle_subtask needs subtask_id.");
          const found = cur.plan.find((s) => s.id === args.subtask_id);
          if (!found) return toolError(`No subtask "${args.subtask_id}" on ${args.id}.`);
          const plan = cur.plan.map((s) => (s.id === args.subtask_id ? { ...s, done: args.done ?? !s.done } : s));
          const t = deps.tickets.update(args.id, { plan });
          return toolText(`Subtask ${args.subtask_id} is now ${args.done ?? !found.done ? "done" : "open"} (${t.planDone}/${t.planTotal}).`);
        }
        if (args.action === "add_note") {
          const t = deps.tickets.addNote(args.id, args.note ?? "", "agent");
          return toolText(`Added note to ${t.id} (${t.notes.length} notes).`);
        }
        if (args.action === "attach_proof") {
          if (!args.file || !IMAGE_FILE.test(args.file)) return toolError("attach_proof needs a valid image file name in .data/images/.");
          if (!existsSync(join(imagesDir(deps.config.paths.dataDir), args.file))) {
            return toolError(`Image "${args.file}" not found in .data/images/. Capture one with kanban_screenshot first.`);
          }
          const t = deps.tickets.addProof(args.id, { file: args.file, caption: args.caption ?? "" }, "agent");
          return toolText(`Attached proof ${args.file} to ${t.id} (${t.proofCount} proofs).`);
        }
        if (args.action === "delete_proof") {
          if (!args.proof_id) return toolError("delete_proof needs proof_id.");
          const t = deps.tickets.deleteProof(args.id, args.proof_id);
          return toolText(`Removed proof ${args.proof_id} from ${t.id}.`);
        }
        deps.tickets.delete(args.id);
        return toolText(`Deleted ticket ${args.id}.`);
      } catch (err) {
        return toolError((err as Error).message);
      }
    },
  });
}
