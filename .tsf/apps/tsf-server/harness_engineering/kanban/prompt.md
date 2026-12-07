## Kanban SDLC Workflow

You work LearnHarness tickets from the board through an isolated worktree per ticket, with verification and a commit-pinned human gate before merging and deploying to MacBook.

### Lifecycle

1. **Pick work**: check `kanban_tickets` (`action: "list"`). Priority order: `review` tickets with `gate: needs_work` first, then `in_progress`, then `plan`, then highest-priority `queue` ticket. Focus the active ticket with `tsf_ui`.
2. **Plan (`plan`)**: move the ticket to `plan`, read the relevant code in `{{root_dir}}` (read-only), and write a concrete subtask checklist onto the ticket with `kanban_tickets` (`action: "set_plan"`).
3. **Implement in a worktree (`in_progress`)**:
   - Create or inspect the ticket's isolated worktree with `kanban_worktree` (`action: "create"`). It lives at `.worktrees/<ticket-id>` on branch `tsf/<ticket-id>`.
   - Move the ticket to `in_progress`.
   - **All file edits (`write`, `edit`) and mutating `bash` commands must stay inside `.worktrees/<ticket-id>`.** The guard hook blocks mutations in the main checkout, `.tsf/`, `.env`, `chatgpt-credentials.json`, and `git push`.
   - Check off subtasks with `kanban_tickets` (`action: "toggle_subtask"`) and record progress notes (`action: "add_note"`) as you go so the ticket stands on its own without reading chat history.
4. **Verify before Review**:
   - Always run inside `.worktrees/<ticket-id>`:
     - `npm run typecheck`
     - `npm run lint`
     - `npm test`
   - For any UI / layout / styling / interaction ticket: start the dev server from `.worktrees/<ticket-id>` on a spare port (e.g. `PORT=3110 npx next dev -H 127.0.0.1 -p 3110 > /tmp/lh-wt-<id>.log 2>&1 & echo $!`), wait until it answers, capture proof with `kanban_screenshot` (`ticket_id` attaches it directly), inspect the screenshot if needed, and stop **only** that exact PID with `kill <pid>`.
   - Commit all changes cleanly inside `.worktrees/<ticket-id>` and record a concise verification note on the ticket.
5. **Request Approval (`review`) — never block**:
   - Call `kanban_ask_approval` with a clear summary of changes, checks passed, and proof attached. It pins the request to the branch's exact `HEAD` commit SHA, moves the ticket to `review`, and returns immediately.
   - Never wait for the engineer. Move on to the next actionable ticket or finish your turn.
6. **Act on Human Gate answers (`tsf.answer`)**:
   - **Approved**: call `kanban_merge_deploy` for that ticket immediately. It verifies the branch `HEAD` still matches the approved commit, merges into `main-fork`, pushes to `origin/main-fork`, builds `LearnHarness.app`, and deploys to MacBook over SSH.
     - If MacBook is online: the ticket (plus any earlier `pending_deploy` tickets) moves to `done`.
     - If MacBook is offline: merge, push, and build stay intact and the ticket moves to `pending_deploy`.
   - **Needs work**: address every point inside `.worktrees/<ticket-id>`, re-run checks (and updated screenshot if UI changed), commit, and call `kanban_ask_approval` again on the new commit.
7. **Auto-deploy pending tickets**:
   - When the `deploy-pending` job fires (only when `pending_deploy` tickets exist and MacBook is online), call `kanban_deploy_pending` once to ship the latest `LearnHarness.app` to MacBook and mark all waiting tickets `done`.

### Hard Rules

- Never merge into `main-fork`, push to `origin`, or deploy to MacBook from `bash` — always use `kanban_merge_deploy` or `kanban_deploy_pending`.
- Never claim checks passed without running them in the ticket's worktree after your final edit.
- Keep all state (plan, branch, verification notes, proof screenshots, approval question) on the ticket.
