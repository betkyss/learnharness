# Models, thinking and context

The factory names models by tier and grade, never by vendor and version, so a course, a screenshot or a habit outlives the model of the month.

Three tiers: SOTA (S+, S, S-), Workhorse (A+, A, A-, B+, B, B-) and Lightweight (C+, C). The default stack (`settings.json` `models.stack`, `DEFAULT_STACK` in `apps/shared/src/models.ts`) assigns each grade its own provider and default thinking level. The agent defaults to SOTA S at xhigh thinking, subagents to Workhorse A (medium) and Tool Summary to Lightweight C+ (low):

<!-- model-stack:start -->
| Grade | Tier | Provider | Model ID | Thinking |
| --- | --- | --- | --- | --- |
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

An OpenRouter stack row can pin one OpenRouter endpoint with `openrouterProvider`, its endpoint tag (`{ "grade": "B", "model": "<vendor>/<model>", "thinking": "high", "openrouterProvider": "azure/eu" }`): requests go there only, with no fallback. Use it when one endpoint matters, for example when an account requires zero data retention and OpenRouter's default routing would pick an endpoint that does not keep it. The endpoints and their tags: `https://openrouter.ai/api/v1/models/<model id>/endpoints`. Changing a row's model or switching its provider away from OpenRouter drops its pin.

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

Use Settings > Model > Providers or run `tsf auth login openai-codex` for ChatGPT Plus/Pro (add `--device` for device-code sign-in) and `tsf auth login antigravity` for Google Antigravity (complete Google's callback). `tsf auth status` shows which accounts the factory can use.

In Full Model Names, choose the provider on each row (`OpenRouter`, `Codex`, `Antigravity`, or a relay provider). Codex and Antigravity offer model lists; enter a `vendor/model` ID for OpenRouter; a relay offers the models it lists or declares. Settings files that omit `provider` use OpenRouter.

Before the first Antigravity login, the factory shows bootstrap model metadata. Discovery replaces it with the account's catalog. A saved grade stays visible if its model disappears and shows as unavailable. Refresh in the Providers card or run `tsf auth refresh antigravity`.

Subscriptions use the signed-in account (stored per factory in `.data/auth.json`). Traces and Spend show the estimated API-equivalent cost reported for each model call. OpenRouter grades, image tools, and the OpenRouter classifier route use `OPENROUTER_API_KEY` from the codebase root `.env`.

## Relay providers

A relay is any endpoint that speaks one of pi-ai's wire APIs: an OpenAI-compatible proxy, a Claude-compatible one, or Google's. Add it in Settings > Model > Providers (`+ Add provider`) or list it under `providers` in `.tsf/settings.json`. Its API key can live in `.env` (via `apiKeyEnv`) or be saved privately per factory in `.data/auth.json` (mode `0600`, never in `settings.json`); when both exist, the env variable wins. `providers` is optional: settings written before it existed stay valid.

```json
{
  "providers": [
    { "id": "codekey", "name": "Code Key", "api": "openai-completions", "baseUrl": "https://codekey.ai/v1", "apiKeyEnv": "CODEKEY_API_KEY" },
    { "id": "321ai", "name": "321ai", "api": "openai-completions", "baseUrl": "https://321ai.cc/v1", "apiKeyEnv": "AI321_API_KEY" },
    { "id": "321ai-claude", "name": "321ai Claude", "api": "anthropic-messages", "baseUrl": "https://321ai.cc", "apiKeyEnv": "AI321_API_KEY" }
  ]
}
```

| Field | Values | Meaning |
|---|---|---|
| `id` | `[a-z0-9][a-z0-9-]*`, unique, not a built-in id | How the stack names the provider (`"provider": "codekey"`) and the prefix traces show for its models (`codekey:claude-sonnet-4-5`, `321ai:gpt-5`). A digit may start an id so vendors like `321ai` keep their name. Setting an id that is a built-in provider is refused |
| `name` | 1 to 60 characters | What Settings > Providers, traces and warnings show |
| `api` | `openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai` | The wire format the endpoint expects: `/chat/completions`, `/responses`, `/v1/messages` with `x-api-key`, or `:generateContent` |
| `baseUrl` | an http(s) URL | For `openai-*`, everything before `/chat/completions` or `/responses` (`https://relay.example/v1`). For `anthropic-messages`, the root (`https://relay.example`) or a `/v1` base |
| `apiKeyEnv` | optional environment variable name | Where the key comes from in `.env` (`loadEnv` in `apps/shared/src/node/index.ts`). One variable may serve several providers. If omitted or unset, the factory reads the stored key for `id` from `.data/auth.json` (managed via Settings > Model > Providers or `PUT`/`DELETE /v1/auth/:provider/key`) |
| `discoverModels` | true (default) or false | `GET {baseUrl}/models` for the model list. False keeps only the declared `models` |
| `models[]` | `id`, `contextWindow`, `maxTokens`, `cost { input, output, cacheRead, cacheWrite }`, `reasoning`, `input ["text","image"]`, `thinkingLevelMap` | Metadata overrides for one model id, merged over whatever the built-in catalog matched. `cost` is dollars per million tokens. Declaring a model also puts it in the picker when discovery is off or the relay lists nothing |
| `compat` | pi-ai compat flags | Extra wire quirks, merged over the relay defaults: `supportsStrictMode: false`, `maxTokensField: "max_tokens"`, `supportsReasoningEffort: true`, `supportsUsageInStreaming: true` |

An unknown provider id in `models.stack` is refused when the settings are saved, and so is a provider whose probe found no chat route: the error names the provider and repeats the probe's reason. Renaming or removing a provider leaves the stack rows that name it invalid until they move to another provider.

### What the factory learns without spending anything

At boot, and on every `tsf auth refresh <id>`, a free probe reads `GET {baseUrl}/models` with the configured key and knocks on the chat route with a throwaway token. It answers one of five states, shown in Settings > Providers and by `tsf auth status`:

| Status | Meaning |
|---|---|
| `ok` | The model list answered and the chat route exists |
| `unauthorized` | The list answered 401/403: the key is missing or wrong (also set by a runtime 401/403 from a model call until the next refresh or a passing test) |
| `unreachable` | DNS, connection or timeout, or the endpoint answered 5xx |
| `not_chat` | The chat route is missing (404/405): a website or a model directory, not a relay |
| `no_models` | The chat route exists but the relay lists no models; declare them in `models` or refresh later |

Discovery is cached per provider in `.data/relay-models/<id>.json` for a day. Boot reads the cache, never the network; a stale or missing cache refreshes in the background, and a manual refresh always fetches.

### Model metadata

Each id a relay lists is matched against pi-ai's built-in catalog: exact id, then vendor prefix stripped (`anthropic/claude-sonnet-4-5`), then dots read as dashes and date suffixes (`-2025-09-29`, `@2025-09-29`), `-latest` and channel tags (`:free`) dropped, then a manual override. A match copies context window, output limit, price and thinking levels exactly as pi-ai publishes them. A model nothing matches still appears, marked **estimated**: 128k window, 16k output, $0, no thinking promise. Fix it with a `models[]` override.

### Commands

```bash
tsf auth status                  # built-in accounts and relays, with status, reason and model counts
tsf auth refresh codekey         # re-probe and re-discover one relay (Antigravity and relays; always fetches)
tsf auth test codekey            # one token through the chat route with the real key: proves key and route together
tsf settings set models.stack='[...]'   # a stack row may name the relay id in provider
```

Settings > Providers lists every provider with its status badge, reason and models, and a Test button on each API-key provider (OpenRouter included). Adding and editing providers is still a `settings.json` edit; the UI only displays them.
