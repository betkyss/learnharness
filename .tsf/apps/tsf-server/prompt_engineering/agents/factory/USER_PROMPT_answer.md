# Human Gate Answer: {{title}}

## Purpose

The engineer answered your approval request on ticket `{{ticket_id}}`. Act on their decision now.

## Variables

- `TICKET`: {{ticket_id}} ({{title}})
- `DECISION`: {{decision}}
- `COMMIT`: {{commit}}

## Engineer's Decision

{{text}}

## Definition Of Done

- If `DECISION` is `approved`, run `kanban_merge_deploy` for `{{ticket_id}}` immediately to merge commit `{{commit}}` into the base branch, push, build `LearnHarness.app` and deploy to MacBook (or leave it in `pending_deploy` if MacBook is offline).
- If `DECISION` is `answers`, the ticket returned to `queue` with the human's answers. Move `{{ticket_id}}` to `plan` or `in_progress`, apply every answer inside the ticket's worktree, finish the merge/implementation, re-run verification (`npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` for upstream syncs), commit cleanly, and either call `kanban_upstream_auto_deploy` (for verified `upstream-sync-*` tickets with no remaining open questions) or `kanban_ask_approval` / `kanban_ask_questions` as appropriate.
- If `DECISION` is `needs_work`, the ticket returned to `queue`. Move `{{ticket_id}}` to `in_progress`, address every point in the engineer's note inside the ticket's worktree, re-run verification, attach updated proof if UI changed, and call `kanban_ask_approval` again on the new commit.
- Reply in one or two sentences stating the concrete result.
