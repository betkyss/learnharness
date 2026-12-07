# Models, thinking and context

The factory names models by tier and grade, never by vendor and version, so a course, a screenshot or a habit outlives the model of the month.

A new factory runs Workhorse A with xhigh thinking. Each grade has its own provider and default thinking level.

<!-- model-stack:start -->
| Grade | Tier | Provider | Model ID | Thinking |
|---|---|---|---|---|
| S+ | SOTA | `antigravity` | `gemini-4-neon` | `xhigh` |
| S | SOTA | `openai-codex` | `gpt-6.2-astra` | `xhigh` |
| S- | SOTA | `openai-codex` | `gpt-6.2-sol` | `max` |
| A+ | Workhorse | `antigravity` | `claude-opus-5-5` | `high` |
| A | Workhorse | `antigravity` | `gemini-4-hydrogen` | `xhigh` |
| A- | Workhorse | `openai-codex` | `gpt-6.1-terra` | `max` |
| B+ | Workhorse | `antigravity` | `claude-sonnet-5-5` | `high` |
| B | Workhorse | `openrouter` | `anthropic/claude-haiku-5.5` | `high` |
| B- | Workhorse | `openrouter` | `deepseek/deepseek-v4.1-flash-1017` | `high` |
| C+ | Lightweight | `openai-codex` | `gpt-6-luna` | `high` |
| C | Lightweight | `openrouter` | `z-ai/glm-5.3-flash` | `high` |
<!-- model-stack:end -->

The agent icon carries more weight the higher the tier. Full Model Names (Settings > Model and Agent settings, off by default) keeps real names hidden everywhere; turned on, the UI shows the model ids and lets you edit each grade's model. It is `models.showAsTiers` turned around.

## Switch

```bash
tsf settings set model=S thinking=xhigh  # select the grade and its thinking level
tsf settings set thinking=medium         # off, minimal, low, medium, high, xhigh, max (the model's own subset applies)
tsf settings set tiers=off               # show real names
```

UI: Settings > Agent settings (the Settings button under the message box, or `S`) holds the tier and thinking. The agent itself can switch with `tsf_settings` when asked, change a grade's model or default thinking with its `stack` field, and compact or start a new context with `tsf_context`. Changes apply from the next request.

## Remap a grade

Edit `models.stack` in `.tsf/settings.json` (one line per grade) or turn tiers off and edit in Settings > Model:

```json
{ "grade": "B", "model": "<vendor>/<model>", "thinking": "high" }
```

Any OpenRouter model id works. Models newer than pi-ai's built-in list are built from OpenRouter's live model list (cached in `.data/openrouter-models.json` for a day). An id OpenRouter does not list shows a warning banner and greys the grade out.

## Context and compaction

`agent.compaction` in settings: a background summary starts at `background` tokens while the agent keeps working; at `force` the next request waits for one. Defaults 200k and 250k of a 1M window. Drag both markers on the context bar in Settings > Context (`C`), or:

```bash
tsf settings set compaction=off          # automatic compaction off (manual still works)
tsf compact                              # compact now
tsf reset                                # new context; history stays stored
```

Points that do not fit a smaller model's window are clamped automatically.

## Connect providers

Use Settings > Model > Providers or run `tsf auth login antigravity` and complete Google's callback. For OpenAI Codex run `tsf auth login openai-codex`. Add `--device` for device-code sign-in. `tsf auth status` shows which accounts the factory can use.

In Full Model Names, choose the provider on each row. Codex and Antigravity offer model lists. Enter a vendor/model ID for OpenRouter. Settings files that omit `provider` use OpenRouter.

Before the first Antigravity login, the factory shows bootstrap model metadata. Discovery replaces it with the account's catalog. A saved grade stays visible if its model disappears and shows as unavailable. Refresh in the Providers card or run `tsf auth refresh antigravity`.

Subscriptions use the signed-in account. Traces and Spend show the estimated API-equivalent cost reported for each model call. OpenRouter grades and the image tools use `OPENROUTER_API_KEY` from the codebase root `.env`.
