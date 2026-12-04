# Models, thinking and context

The factory names models by tier and grade, never by vendor and version, so a course, a screenshot or a habit outlives the model of the month.

Three tiers: SOTA (S+, S, S-), Workhorse (A+, A, A-, B+, B, B-) and Lightweight (C+, C). The default stack (settings.json `models.stack`, `DEFAULT_STACK` in `apps/shared/src/models.ts`) runs every grade at high thinking, and the agent defaults to Workhorse A:

<!-- model-stack:start -->
| Tier | Model | OpenRouter id | $ in / out per 1M |
| --- | --- | --- | --- |
| S+ | Claude Fable 5.2 | `anthropic/claude-fable-5.2` | 8 / 40 |
| S | Gemini 4 Neon | `google/gemini-4-neon` | 3 / 15 |
| S- | Claude Opus 5.5 | `anthropic/claude-opus-5.5` | 4 / 20 |
| A+ | GPT-6.2 Astra | `openai/gpt-6.2-astra` | 8 / 40 |
| A | GPT-6.2 Sol | `openai/gpt-6.2-sol` | 2 / 10 |
| A- | Gemini 4 Hydrogen | `google/gemini-4-hydrogen` | 1.5 / 7.5 |
| B+ | Kimi K3.1 Pro | `moonshotai/kimi-k3.1-pro` | 0.25 / 8.8 |
| B | Claude Haiku 5.5 | `anthropic/claude-haiku-5.5` | 0.1 / 0.5 |
| B- | DeepSeek V4.1 Flash 1017 | `deepseek/deepseek-v4.1-flash-1017` | 0.15 / 0.6 |
| C+ | MiniMax M3.1 Flash | `minimax/minimax-m3.1-flash` | 0.07 / 0.3 |
| C | GLM 5.3 Flash | `z-ai/glm-5.3-flash` | 0.15 / 0.5 |
<!-- model-stack:end -->

The agent icon carries more weight the higher the tier. Full Model Names (Settings > Model and Agent settings, off by default) keeps real names hidden everywhere; turned on, the UI shows the model ids and lets you edit each grade's model. It is `models.showAsTiers` turned around.

## Switch

```bash
tsf settings set model=S                 # the grade; its default thinking comes with it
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

## Another provider

v1 runs every model through OpenRouter (`src/durable/models.ts`). Another provider means another pi-ai provider in `createModelCatalog`; keep the stack's tier display untouched.
