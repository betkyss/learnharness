# Prompt engineering

Every prompt is a file, never a string in code. All of them apply from the agent's next request; none needs a restart.

| Prompt | File | Role |
|---|---|---|
| System prompt | `.tsf/apps/tsf-server/prompt_engineering/members/<id>/SYSTEM_PROMPT.md`, one per member | Identity, **Mission**, workspace, how the agent works. The first section of every request. Takes `{{member_id}}`, `{{member_role}}` and `{{team_name}}` too |
| Snippets | `snippets` in the member's `.tsf/members/<id>/settings.json` | Pieces of markdown appended right after the system prompt while enabled, in order. Same variables |
| Cron wrapper | `prompt_engineering/agents/factory/USER_PROMPT_cron.md` | Frames each cron run: its purpose, the job's name, schedule and time as variables, the job's prompt under `## Job`, and the definition of done every run shares |
| Page button wrapper | `prompt_engineering/agents/factory/USER_PROMPT_page_action.md` | Wraps text sent by a button in a page |
| Images wrapper | `prompt_engineering/agents/factory/USER_PROMPT_chat_images.md` | Wraps a message sent with dropped images: the files' paths, opened with `read` before the answer |
| Team message wrapper | `prompt_engineering/agents/factory/USER_PROMPT_team_message.md` | Wraps a team message: who sent it, the conversation and its participants, the last few messages, refs, and a definition of done that forbids bare acknowledgements ([team.md](team.md)) |
| Extension sections | `.tsf/apps/tsf-server/harness_engineering/<extension>/prompt.md` | Teach that extension's tools; dropped when the extension is off |

## Variables

`{{factory_name}}`, `{{workspace}}`, `{{root_dir}}`, `{{tsf_dir}}`, `{{time_zone}}` in the system prompt and in extension sections. The cron wrapper takes `{{name}}`, `{{description}}`, `{{time}}`, `{{prompt}}` (the job's prompt with its headings nested one level); the page wrapper `{{title}}`, `{{page_id}}`, `{{text}}`; the images wrapper `{{text}}`, `{{images}}`. An unknown variable fails: the API refuses to save it, and a hand edit falls back to the raw text with a warning in the log. So a prompt never holds a literal `{{` for anything else: write a template's slots another way (`[[name]]`).

## The user prompt format

The system prompt is the law for every request. A user prompt is one task: a cron job's prompt, a wrapper, a request written for the agent. Write every user prompt in markdown with these sections, in this order:

| Section | Required | What it holds |
|---|---|---|
| `## Purpose` | yes | One or two sentences: what one run produces and why it matters. No steps. |
| `## Variables` | no | Named text reused across this prompt only, one per bullet: `` - `PAGE`: Pulse ``. Upper snake case names, used by name in the other sections, defined once so a change happens in one place. A wrapper puts its `{{placeholders}}` here. |
| `## Instructions` | no | Rules and edge cases that are not steps, one per bullet: what to skip, limits, what not to do, what to do when something is missing or empty. |
| `## Workflow` | yes | Numbered steps for one run, in order, using variables by name. |
| `## Definition Of Done` | yes | Checkable conditions that must all hold before the reply, ending with the reply's shape. If one is false, the run is not done. |

The cron wrapper follows the same format, and a job's prompt nests inside it: the server pushes the job's headings down one level under the wrapper's `## Job`, so the agent reads one Purpose and one Definition Of Done at the top and the job's own sections beneath. Settings > Cron renders job prompts as markdown, and so does the transcript for each cron run. Skeleton: [templates/cron-prompt.md](../templates/cron-prompt.md).

## Rules

- `USER_PROMPT_*.md` files keep a `## Definition Of Done` section: the server refuses to load one without it.
- Keep the system prompt stable: it is cached by the provider, and anything that changes per request (a clock, a counter) makes every request pay full price. Put changing facts in pages, cron prompts or tool results.
- Mission first, mechanics in extension sections. When you add a tool, teach it in its extension's `prompt.md`, not in the system prompt.
- Never use `|` or `·` as separators in prompts that shape UI text.

## Change it

- **By file**: edit and save. Check the result with `tsf prompt --rendered`.
- **Through the API** (validates variables first): `tsf prompt set --file path/to/SYSTEM_PROMPT.md`.
- **In the UI**: Settings > Prompt (`P`). Rendered shows every section with its attribution: **Custom** (`SYSTEM_PROMPT.md` and each enabled snippet, written for this factory) or **Extension** (an extension's `prompt.md`), its source and the file to change. Edit changes `SYSTEM_PROMPT.md`. Snippets lists, adds, edits, turns on or off and deletes snippets.
- **By the agent**: `tsf_settings` with `system_prompt`, and `tsf_snippets` (list, create, update with `enabled`, delete), when the engineer asks it to.
- **Snippets from a terminal**: `tsf snippets`, `tsf snippets add --title "Release rules" --file rules.md`, `tsf snippets update <id> --off`, `tsf snippets rm <id>`.

Prefer a snippet for a rule you may turn off later, or one a cloned factory may not want. Keep the mission in `SYSTEM_PROMPT.md`.
