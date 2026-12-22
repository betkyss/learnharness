# Add an extension

An extension is a pi-durable bundle: tools, a prompt section that teaches them, and optional hooks that watch or block tool calls. The factory agent runs the extensions listed in `harness_engineering/index.ts`; Settings > Harness turns each on or off (except the locked `factory` one).

Shipped extensions, one catalog (`harness_engineering/index.ts`). Each member installs the ids its team entry lists in `.tsf/settings.json` (`["*"]` for all), and a new extension joins a member by adding its id there:

| Extension | Folder | Gives the agent |
|---|---|---|
| `factory` (locked) | `factory/` | The system prompt from the member's `prompt_engineering/members/<id>/SYSTEM_PROMPT.md` |
| `identity` | `identity/` | `agent_identity`: its own name |
| `coding-tools` | `coding/` | pi's default tools: `read`, `write`, `edit`, `bash` |
| `pages` | `pages/` | `pages_read`, `pages_create`, `pages_update`, `pages_delete` and the page kit |
| `images` | `images/` | `image_create`, `image_edit` through OpenRouter (default `openai/gpt-image-2.5-sunburst`) |
| `preferences` | `preferences/` | `create_user_preference`, `read_user_preferences`, `update_user_preference`, `delete_user_preference`, and the loaded preferences section |
| `subagents` | `subagents/` | `subagent_run`, `subagent_read`, `subagent_stop` |
| `jobs` | `jobs/` | `jobs_list`, `jobs_run`, `jobs_read`, `jobs_stop` |
| `classifier` | `classifier/` | `ask_classifier_model` |
| `tool-summary` | `tool-summary/` | No tools: a Lightweight model sums up tool calls in the agent panel, every N calls (settings in Settings > Harness) |
| `tsf` | `tsf/` | `tsf_cron`, `tsf_settings`, `tsf_snippets`, `tsf_themes`, `tsf_context`, `tsf_ui`, `tsf_traces`: everything the UI can do |
| `team` (locked) | `team/` | `team_members`, `team_send`, `team_conversations`, `team_status`, and on the Lead only `team_read`, `team_settings`, `team_interrupt` ([team.md](team.md)) |
| `subagent` (subagents only) | `subagents/` | What every subagent runs with first: its basics, its budget, `check_spend`, `check_time`. Marked `subagentOnly`, so the factory agent never selects it and the UI never lists it |

## Steps

1. Create `.tsf/apps/tsf-server/harness_engineering/<name>/` with:
   - `<name>.ts` from [../templates/extension.ts](../templates/extension.ts)
   - `prompt.md` from [../templates/prompt.md](../templates/prompt.md)
   - `tools/<tool>.ts` from [../templates/tool.ts](../templates/tool.ts) (see [add-tool.md](add-tool.md))
2. Register it in `harness_engineering/index.ts`:

```ts
import { opsExtension } from "./ops/ops.ts";
// ...
return [factoryExtension(deps), codingExtension(), pagesExtension(deps), tsfExtension(deps), opsExtension(deps)];
```

   Order is the order of prompt sections and tools in each request. Put mission-specific extensions last.
3. `cd .tsf/apps/tsf-server && npx tsc -p .`, `just tsf test all`, `just tsf restart`.
4. Verify: `tsf extensions` lists it as on, `tsf prompt --rendered` shows its section, `tsf tools` shows its tools.

## Hooks

`hook(ToolTask, { beforeTool, afterTool })` sees every tool call: return `{ block: "reason" }` to stop one (the model gets the reason), or `{ arguments }` to rewrite it. `hook(GenerationTask, { beforeRequest, afterResponse, onYield })` sees model requests. Hooks never throw on purpose: a throw blocks the call. Example: the push-to-main guard in the template.

A hook is how a human gate holds. The agent has `bash`, so an ask tool alone does not stop `git merge` on main. The extension that owns the gated work also carries its guard: block `bash` commands that write git or install packages outside the item's worktree, and `write` or `edit` calls on files outside it. Read-only commands must still pass (`cat package.json 2>&1 | head` is not a write). See the human gate in [configure.md](configure.md#patterns-worth-reusing).

## Keep it toggleable

An extension the user turns off loses its tools and its section from the next request. Do not make other extensions depend on its tools; shared code goes in `src/` as a module (like `src/images/`).
