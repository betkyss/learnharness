# `.tsf/settings.json`

The factory's whole configuration. Changed by the UI, the agent (`tsf_settings`, `tsf_cron`), the CLI (`tsf settings set`, `tsf cron ...`), the API (`PATCH /v1/settings`) or by hand. The server validates every change, writes the file atomically, and reloads hand edits within a second. An invalid field keeps its previous value and shows a warning.

```json
{
  "name": "Tiny Software Factory",
  "workspace": "root",
  "theme": "factory",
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
  "hotkeys": { "cron": "shift+c" },
  "animations": { "sliding": true, "caret": true, "thinking": true, "press": true, "toolPop": true, "unread": true, "countUp": true, "barPulse": "waterDrop" },
  "navBars": { "global": [{ "id": "status", "width": "small", "visible": true }, { "id": "spacer", "width": "small", "visible": true }], "pages": [], "center": [], "agent": [] }
}
```

| Field | Values | Meaning |
|---|---|---|
| `name` | 1 to 60 characters | Top bar and `{{factory_name}}` in prompts |
| `workspace` | `root`, `tsf` | The agent's working directory: the codebase root, or `.tsf/` only |
| `theme` | `factory`, `midnight`, `ember`, `terminal`, `paper`, `glacier`, `synthwave`, `blueprint`, or a custom theme's id | `apps/shared/src/themes.ts` |
| `agent.model` | `S+`, `S`, `S-`, `A+`, `A`, `A-`, `B+`, `B`, `B-`, `C+`, `C` | The grade the agent runs on; must exist in the stack. Default `S`, with `agent.thinking` xhigh |
| `agent.thinking` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` | Clamped to what the model accepts |
| `agent.whenBusy` | `followUp`, `steer` | A message while the agent works: queue after the run, or join it |
| `agent.disabledTools` | tool names | Off for the agent from the next request |
| `agent.disabledExtensions` | extension names | `factory` cannot be turned off |
| `agent.compaction` | `enabled`, `background`, `force` (tokens) | Background summary point and blocking point |
| `models.showAsTiers` | boolean | Hide real model names in the UI (default true) |
| `showCronRuns` | boolean | Show every scheduled run in the agent panel, the ones a gate skips too (default false) |
| `models.thinkingDisplay` | `full`, `entry`, `hide` | How the agent's thinking shows in the chat: every block open (each scrolls past 280px), a closed Thinking entry (default), or hidden. Settings > Model > Thinking in chat |
| `models.stack` | one row per grade | `provider` is `antigravity`, `openai-codex`, `openrouter` (omitted for OpenRouter) or the `id` of an entry in `providers`. `model` is the provider model ID (`vendor/model` on OpenRouter). `thinking` is applied when the grade is picked. Optional `openrouterProvider` pins one OpenRouter endpoint tag like `"azure/eu"` (OpenRouter rows only). Default models: [../cookbooks/models.md](../cookbooks/models.md) |
| `providers[]` | `id` (lowercase letters, digits and dashes; not a built-in id), `name` (1 to 60 characters), `api` (`openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai`), `baseUrl` (http/https), optional `apiKeyEnv` (an environment variable name), `discoverModels` (default true), `models[]` (`id`, `contextWindow`, `maxTokens`, `cost`, `reasoning`, `input`, `thinkingLevelMap` overrides), `compat` (extra pi-ai flags) | Relay providers: OpenAI/Anthropic/Google-compatible endpoints the stack may name. The key is read from `apiKeyEnv` (in `.env`) when set, otherwise from `.data/auth.json` by provider `id` (saved via Settings > Model > Providers or `PUT /v1/auth/:provider/key`; raw keys are refused in `settings.json`). `models[]` declares models when discovery is off or the relay lists none. See [../cookbooks/models.md](../cookbooks/models.md) |
| `cron[]` | `id`, `name`, `schedule`, `prompt` (cron prompts) or `job` (cron jobs), `enabled` | See [../cookbooks/cron.md](../cookbooks/cron.md) |
| `customThemes[]` | `id`, `name`, `mode`, `colors` (13 hex values), `radius` (0 to 24), `font` (`sans`, `mono`) | Themes made in Settings > Theme or by `tsf_themes`; `theme` may name one. See [../cookbooks/themes.md](../cookbooks/themes.md) |
| `snippets[]` | `id`, `title`, `text`, `enabled` | Markdown appended after `SYSTEM_PROMPT.md` while enabled, in order; same `{{variables}}`. See [../cookbooks/prompts.md](../cookbooks/prompts.md) |
| `hotkeys` | action id to combo | Overrides only; every other action keeps its default from `apps/shared/src/hotkeys.ts`. A patch merges, and `null` puts an action back on its default. Two actions cannot share a combo |
| `agentName` | up to 40 characters, empty for none | Agent identity: the agent panel's title, the message box, `{{agent_name}}` in prompts. `agent_identity` sets it |
| `subagents` | `model` (grade), `thinking`, `maxSpend` (dollars, 0.01 to 25), `maxMinutes` (1 to 240), `maxRunning` (1 to 12) | Defaults for specialized subagents. Settings > Subagents, `tsf_settings` subagents, `tsf settings set subagents.max-spend=0.5`. Default A, medium, $0.25, 10 minutes, 4 at once |
| `toolSummary` | `every` (1 to 10), `model` (grade), `thinking`, `lines` (1 to 5), `prompt` (the one custom prompt, up to 4000 characters, empty for none), `custom` (true runs `prompt`, false the default prompt) | The Tool Summary extension: sum up every N tool calls on this grade. `lines` is display only: how many lines a summary shows in the agent panel before it is cut off. Settings > Tool Summary (`U`) shows the Default prompt and, once saved, the Custom prompt beside it. Default every call on C+, low thinking, 1 line, the default prompt. On or off with the `tool-summary` extension |
| `pages` | `label` (1 to 24 characters), `folders` (boolean) | The list on the left: its plural name and whether it has folders. A running factory that writes reports sets `label` "Reports" and `folders` false: the list becomes a feed, newest first, with each page's `tag` and `headline`. Default "Pages", folders on |
| `brand` | `icon`, `favicon`: SVG markup (up to 20,000 characters, no scripts), empty for none | The product the factory works on: its icon after the factory's mark in the top bar, and the browser tab's icon. `tsf settings set brand.icon=@icon.svg` reads a file |
| `navBars` | `global`, `pages`, `center`, `agent`: ordered lists of `{ id, width, visible }` | Settings > Nav Bars. Items are listed in `NAV_ITEMS` in `apps/shared/src/nav-bars.ts`: agent controls (`status`, `model` picker, `context`, `contextBar`, `compact`, `newSession`), usage (`spend`, `spendTotal`, `runsToday`, `toolCallsToday`, `tokensIn`, `tokensOut`, `tokensTotal`, `avgRun`), panels and pages (`panels`, `unselect`, `newFolder`), settings (`settings` and one `open<Tab>` per tab), and `spacer` (repeatable, up to 6 per bar). Width `small`, `half` or `full` (a row of its own). A patch replaces the bars it gives; an item placed there leaves its old bar, and an item in no bar goes back to its home bar, hidden. Defaults in `apps/shared/src/nav-bars.ts` |
| `animations` | switches (booleans, all on by default), `barPulse` style | Settings > Animations. Switches (`ANIMATION_SWITCHES` in `apps/shared/src/api.ts`): `sliding` (the list and the agent slide), `caret` (typing caret while the agent writes), `thinking` (the live Thinking entry shimmers), `press` (buttons give, switches spring), `toolPop` (a finished tool's check pops, a failed one shakes), `unread` (a changed page's dot breathes), `countUp` (nav bar figures count up). `barPulse` (default `waterDrop`): how a panel's header shows an update, one of `off`, `waterDrop`, `pulse`, `sweep`, `underline`, `glow`, `rings`, `titleGlow` (`BAR_PULSES` in `apps/shared/src/api.ts`). An older `waterDrop: false` reads as `off` |

Environment, not settings: `OPENROUTER_API_KEY` (optional: OpenRouter grades, images and the OpenRouter classifier route), `TYPESAFE_API_KEY` (the classifier's direct route), one variable per relay provider (whatever its `apiKeyEnv` names, such as `CODEKEY_API_KEY`), `TSF_CLASSIFIER_MODEL`, `TSF_PORT`, `TSF_HOST`, `TSF_PROVIDER` (`faux`), `TSF_TOKEN`, `TZ`, `TSF_LOG` (`debug`), `TSF_OPEN=off` (`tsf open`, `just tsf up` and `deploy open` never open a browser on this machine). OAuth credentials for OpenAI Codex and Google Antigravity live per factory in `.data/auth.json` (mode `0600`). Paths for tests: `TSF_DIR`, `TSF_SETTINGS`, `TSF_DATA_DIR`, `TSF_CLIENT_DIR`, `TSF_ROOT` (the codebase the agent and the factory's services work in, default the directory that holds `.tsf/`), `TSF_ENV_FILE=none`.
