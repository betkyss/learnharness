# Settings: the team and its members

Level 3 keeps two kinds of settings file, both committed, both validated and hot reloaded the same way. The server validates every change, writes the file atomically, and reloads hand edits within a second. An invalid field keeps its previous value and shows a warning. Init writes `{}` to each, and `{}` reads as every default.

- **Team settings**, `.tsf/settings.json`: the team's name, its members in switcher order, the Lead, the team-wide look and the communication limits. The server finds `.tsf/` by this file.
- **Member settings**, `.tsf/members/<id>/settings.json`: one per member, the Level 2 schema below.

## Team settings (`.tsf/settings.json`)

Changed by `PATCH /v1/team` (name, members' role, description and theme, `communication`, `switcher`), by any member's look changes (below), by the Lead's `team_settings` member theme, or by hand. The roster, a member's `list` and `extensions`, and `lead` change only by hand and need a restart; the server warns until then. The defaults (the Empty Factory):

```json
{
  "name": "Tiny Software Factory",
  "lead": "lead",
  "members": [
    { "id": "lead",     "role": "Lead",     "list": "conversations", "description": "Leads the team. Reads every factory, prompts and steers the members, and never does their work.", "extensions": ["factory", "identity", "coding-tools", "preferences", "subagents", "jobs", "classifier", "tool-summary", "tsf", "team"], "theme": { "accent": "slot-1", "tint": 0.05 } },
    { "id": "member-1", "role": "Member 1", "list": "pages", "description": "A blank member, waiting to be configured.", "extensions": ["*"], "theme": { "accent": "slot-2", "tint": 0.05 } },
    { "id": "member-2", "role": "Member 2", "list": "pages", "description": "A blank member, waiting to be configured.", "extensions": ["*"], "theme": { "accent": "slot-3", "tint": 0.05 } },
    { "id": "member-3", "role": "Member 3", "list": "pages", "description": "A blank member, waiting to be configured.", "extensions": ["*"], "theme": { "accent": "slot-4", "tint": 0.05 } }
  ],
  "look": { "theme": "factory", "customThemes": [], "brand": { "icon": "", "favicon": "" }, "animations": {}, "hotkeys": {} },
  "communication": { "maxMessagesPerConversation": 24, "maxOpenConversations": 12, "deliverWhenBusy": "followUp" },
  "switcher": { "previewItems": 4 }
}
```

| Field | Values | Meaning |
|---|---|---|
| `name` | 1 to 60 characters | The team's name: the top bar title and the SAT switcher's |
| `lead` | a member id | The member that leads. Its Lead-only tools register on it alone |
| `members[]` | `id`, `role`, `list`, `description`, `extensions`, `theme` | In switcher order. `id`: lowercase letters, digits and dashes, naming the member's settings dir, data dir, mission dir and jobs dir. `role`: the card's chip, up to 24 characters. `list`: `pages`, `conversations`, `kanban` or `support` (a kind needs a list provider). `description`: one line on its card. `extensions`: catalog ids, or `["*"]` for all; `factory` and `team` are always in. `theme`: its member theme |
| `members[].theme` | `accent`: a hex color or `slot-1` to `slot-4`; `tint`: 0 to 0.1 | The member's subtle variant of the team theme. `slot-1` is the base theme's own accent and leaves the theme unchanged. Default tint 0.05 |
| `look` | `theme`, `customThemes`, `brand`, `animations`, `hotkeys` | The team-wide look. Same values as Level 2's keys of those names (below); they moved here from each member |
| `communication` | `maxMessagesPerConversation` (4 to 200), `maxOpenConversations` (1 to 100), `deliverWhenBusy` (`followUp`, `steer`) | The guards on team messages, and how a message reaches a working member |
| `switcher.previewItems` | 0 to 8 | How many of a member's list items its switcher card shows |

**The look is the team's.** `theme`, `customThemes`, `brand`, `animations` and `hotkeys` live in `look`, never in a member's file. A member's settings still read them (`GET /m/<id>/v1/settings` returns them, merged), and a member's change to them (Settings > Theme, Animations, Hotkeys; `tsf_settings`; `tsf -m <id> settings set theme=...`; `PATCH /m/<id>/v1/settings`) writes the team value, so it changes every member. A member's own `memberTheme` reads and writes its entry's `theme` here.

## Member settings (`.tsf/members/<id>/settings.json`)

Each member's whole configuration as a Level 2 factory. Changed by the UI with that member in front, its agent (`tsf_settings`, `tsf_cron`), the Lead's `team_settings`, the CLI (`tsf -m <id> settings set`, `tsf -m <id> cron ...`), the API (`PATCH /m/<id>/v1/settings`) or by hand. A member's `{}` reads as the Level 2 defaults with its role as its `name`, on Workhorse A (`agent.model: "A"`) at `agent.thinking: "high"`; the Lead's defaults run on SOTA S+ at medium thinking and also carry the `team-catch-up` cron job, on, and its list bar's `conversationFilter`, full width after `unselect`, with `newFolder` hidden. Once any setting changes, the file holds every value, so it pins what it held (a later change to the defaults does not reach it).

A member configured with a mix of subscriptions and OpenRouter could use the following stack.

```json
{
  "name": "Member 1",
  "workspace": "root",
  "agent": {
    "model": "S",
    "thinking": "xhigh",
    "whenBusy": "steer",
    "disabledTools": [],
    "disabledExtensions": [],
    "compaction": { "enabled": true, "background": 200000, "force": 250000 }
  },
  "models": {
    "showAsTiers": true,
    "thinkingDisplay": "entry",
    "stack": [
      { "grade": "S+", "provider": "antigravity", "model": "gemini-4-neon", "thinking": "xhigh" },
      { "grade": "S", "provider": "openai-codex", "model": "gpt-6.2-astra", "thinking": "xhigh" },
      { "grade": "S-", "provider": "openai-codex", "model": "gpt-6.2-sol", "thinking": "max" },
      { "grade": "A+", "provider": "antigravity", "model": "claude-opus-5-5", "thinking": "high" },
      { "grade": "A", "provider": "antigravity", "model": "gemini-4-hydrogen", "thinking": "xhigh" },
      { "grade": "A-", "provider": "openai-codex", "model": "gpt-6.1-terra", "thinking": "max" },
      { "grade": "B+", "provider": "antigravity", "model": "claude-sonnet-5-5", "thinking": "high" },
      { "grade": "B", "model": "anthropic/claude-haiku-5.5", "thinking": "high" },
      { "grade": "B-", "model": "deepseek/deepseek-v4.1-flash-1017", "thinking": "high" },
      { "grade": "C+", "provider": "openai-codex", "model": "gpt-6-luna", "thinking": "high" },
      { "grade": "C", "model": "z-ai/glm-5.3-flash", "thinking": "high" }
    ]
  },
  "cron": [
    { "id": "codebase-pulse", "name": "Codebase pulse", "schedule": "0 9 * * 1-5", "prompt": "...", "enabled": false }
  ],
  "navBars": { "global": [{ "id": "status", "width": "small", "visible": true }, { "id": "spacer", "width": "small", "visible": true }], "pages": [], "center": [], "agent": [] }
}
```

| Field | Values | Meaning |
|---|---|---|
| `name` | 1 to 60 characters | The member's factory name: its card and `{{factory_name}}` in prompts. Default: its role |
| `workspace` | `root`, `tsf` | The agent's working directory: the codebase root, or `.tsf/` only |
| `theme` (team `look`) | `factory`, `midnight`, `ember`, `terminal`, `paper`, `glacier`, `synthwave`, `blueprint`, or a custom theme's id | `apps/shared/src/themes.ts` |
| `agent.model` | `S+`, `S`, `S-`, `A+`, `A`, `A-`, `B+`, `B`, `B-`, `C+`, `C` | The grade the agent runs on; must exist in the stack. Default `S+` at medium thinking for the Lead, `A` at high thinking for members |
| `agent.thinking` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` | Clamped to what the model accepts |
| `agent.whenBusy` | `followUp`, `steer` | A message while the agent works: queue after the run, or join it |
| `agent.disabledTools` | tool names | Off for the agent from the next request |
| `agent.disabledExtensions` | extension names | `factory` cannot be turned off |
| `agent.compaction` | `enabled`, `background`, `force` (tokens) | Background summary point and blocking point |
| `models.showAsTiers` | boolean | Hide real model names in the UI (default true) |
| `showCronRuns` | boolean | Show every scheduled run in the agent panel, the ones a gate skips too (default false) |
| `models.thinkingDisplay` | `full`, `entry`, `hide` | How the agent's thinking shows in the chat: every block open (each scrolls past 280px), a closed Thinking entry (default), or hidden. Settings > Model > Thinking in chat |
| `models.stack` | one row per grade | `provider` is `antigravity`, `openai-codex`, `openrouter` (omitted for OpenRouter) or the `id` of an entry in `providers`. `model` is the provider model ID (`vendor/model` on OpenRouter). `thinking` is applied when the grade is picked. Optional `openrouterProvider` pins one OpenRouter endpoint tag like `"azure/eu"` (OpenRouter rows only). Default models: [../cookbooks/models.md](../cookbooks/models.md) |
| `providers[]` | `id` (lowercase letters, digits and dashes; not a built-in id), `name` (1 to 60 characters), `api` (`openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai`), `baseUrl` (http/https), optional `apiKeyEnv` (an environment variable name), `discoverModels` (default true), `models[]` (`id`, `contextWindow`, `maxTokens`, `cost`, `reasoning`, `input`, `thinkingLevelMap` overrides), `compat` (extra pi-ai flags) | Relay providers: OpenAI/Anthropic/Google-compatible endpoints the stack may name. The key is read from `apiKeyEnv` (in `.env`) when set, otherwise from `.data/members/<id>/auth.json` by provider `id` (saved via Settings > Model > Providers or `PUT /v1/auth/:provider/key`; raw keys are refused in `settings.json`). `models[]` declares models when discovery is off or the relay lists none. See [../cookbooks/models.md](../cookbooks/models.md) |
| `cron[]` | `id`, `name`, `schedule`, `prompt` (cron prompts) or `job` (cron jobs), `enabled` | See [../cookbooks/cron.md](../cookbooks/cron.md) |
| `customThemes[]` (team `look`) | `id`, `name`, `mode`, `colors` (13 hex values), `radius` (0 to 24), `font` (`sans`, `mono`) | Themes made in Settings > Theme or by `tsf_themes`; `theme` may name one. See [../cookbooks/themes.md](../cookbooks/themes.md) |
| `snippets[]` | `id`, `title`, `text`, `enabled` | Markdown appended after `SYSTEM_PROMPT.md` while enabled, in order; same `{{variables}}`. See [../cookbooks/prompts.md](../cookbooks/prompts.md) |
| `hotkeys` (team `look`) | action id to combo | Overrides only; every other action keeps its default from `apps/shared/src/hotkeys.ts`. A patch merges, and `null` puts an action back on its default. Two actions cannot share a combo where both work. `switcherMember1` to `switcherMember6` (default `1` to `6`) act only inside the open switcher, so a bare digit is fine for them; `conversations` (`v`) and `conversationPrompt` (`k`) open Settings > Team |
| `agentName` | up to 40 characters, empty for none | Agent identity: the agent panel's title, the message box, `{{agent_name}}` in prompts. `agent_identity` sets it |
| `subagents` | `model` (grade), `thinking`, `maxSpend` (dollars, 0.01 to 25), `maxMinutes` (1 to 240), `maxRunning` (1 to 12) | Defaults for specialized subagents. Settings > Subagents, `tsf_settings` subagents, `tsf settings set subagents.max-spend=0.5`. Default A, medium, $0.25, 10 minutes, 4 at once |
| `toolSummary` | `every` (1 to 10), `model` (grade), `thinking`, `lines` (1 to 5), `prompt` (the one custom prompt, up to 4000 characters, empty for none), `custom` (true runs `prompt`, false the default prompt) | The Tool Summary extension: sum up every N tool calls on this grade. `lines` is display only: how many lines a summary shows in the agent panel before it is cut off. Settings > Tool Summary (`U`) shows the Default prompt and, once saved, the Custom prompt beside it. Default every call on C, low thinking, 1 line, the default prompt. On or off with the `tool-summary` extension |
| `pages` | `label` (1 to 24 characters), `folders` (boolean) | The list on the left: its plural name and whether it has folders. A running factory that writes reports sets `label` "Reports" and `folders` false: the list becomes a feed, newest first, with each page's `tag` and `headline`. Default "Pages", folders on |
| `brand` (team `look`) | `icon`, `favicon`: SVG markup (up to 20,000 characters, no scripts), empty for none | The product the factory works on: its icon after the factory's mark in the top bar, and the browser tab's icon. `tsf settings set brand.icon=@icon.svg` reads a file |
| `memberTheme` (team `members[].theme`) | `{ accent, tint }` | This member's variant of the team theme. Settings > Theme > This member, `tsf_settings` member_theme, `tsf -m <id> settings set member-theme.accent=slot-3 member-theme.tint=0.06` |
| `navBars` | `global`, `pages`, `center`, `agent`: ordered lists of `{ id, width, visible }` | Settings > Nav Bars. Items are listed in `NAV_ITEMS` in `apps/shared/src/nav-bars.ts`: agent controls (`status`, `model` picker, `context`, `contextBar`, `compact`, `newSession`, `runJob`: every member's jobs in one menu, run after a confirm, shown in the global bar by default), usage (`spend`, `spendTotal`, `runsToday`, `toolCallsToday`, `tokensIn`, `tokensOut`, `tokensTotal`, `avgRun`), panels and pages (`panels`, `unselect`, `newFolder`, `conversationFilter`: the Lead's list filter, full width, shown only on a conversations list), settings (`settings` and one `open<Tab>` per tab), and `spacer` (repeatable, up to 6 per bar). Width `small`, `half` or `full` (a row of its own). A patch replaces the bars it gives; an item placed there leaves its old bar, and an item in no bar goes back to its home bar, hidden. Defaults in `apps/shared/src/nav-bars.ts` |
| `animations` (team `look`) | switches (booleans, all on by default), `barPulse` style | Settings > Animations. Switches (`ANIMATION_SWITCHES` in `apps/shared/src/api.ts`): `sliding` (the list and the agent slide), `caret` (typing caret while the agent writes), `thinking` (the live Thinking entry shimmers), `press` (buttons give, switches spring), `toolPop` (a finished tool's check pops, a failed one shakes), `unread` (a changed page's dot breathes), `countUp` (nav bar figures count up). `barPulse` (default `waterDrop`): how a panel's header shows an update, one of `off`, `waterDrop`, `pulse`, `sweep`, `underline`, `glow`, `rings`, `titleGlow` (`BAR_PULSES` in `apps/shared/src/api.ts`). An older `waterDrop: false` reads as `off` |

Environment, not settings: `OPENROUTER_API_KEY` (optional: OpenRouter grades, images and the OpenRouter classifier route), `TYPESAFE_API_KEY` (the classifier's direct route), one variable per relay provider (whatever its `apiKeyEnv` names, such as `CODEKEY_API_KEY`), `TSF_CLASSIFIER_MODEL`, `TSF_PORT`, `TSF_HOST`, `TSF_PROVIDER` (`faux`), `TSF_TOKEN`, `TZ`, `TSF_LOG` (`debug`), `TSF_OPEN=off` (`tsf open`, `just tsf up` and `deploy open` never open a browser on this machine). OAuth credentials for OpenAI Codex and Google Antigravity live per member in `.data/members/<id>/auth.json` (mode `0600`). Paths for tests: `TSF_DIR`, `TSF_SETTINGS` (the team settings file; member files sit in `members/<id>/` beside it), `TSF_DATA_DIR` (the team data dir; each member's is `members/<id>/` inside it), `TSF_CLIENT_DIR`, `TSF_ROOT` (the codebase the agent and the factory's services work in, default the directory that holds `.tsf/`), `TSF_ENV_FILE=none`.
