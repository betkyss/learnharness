# Give the agent a new tool

Reach for a tool when the agent needs something `bash` cannot do well: an API behind a key, a query it runs every cron cycle, an effect that must happen exactly once, or structured data it should not parse by hand. Otherwise the agent can already run any CLI in its workspace.

Tools live in extensions: `.tsf/apps/tsf-server/harness_engineering/<extension>/tools/<tool-name>.ts`. Add to an existing extension when the tool fits its job; create one with [add-extension.md](add-extension.md) when it starts a new capability (most custom work: one extension named after the factory's mission).

## Steps

1. **Copy the template**: [../templates/tool.ts](../templates/tool.ts) to `harness_engineering/<extension>/tools/<tool-name>.ts`. It is a working tool (public status pages) with every convention commented.
2. **Shape it**:
   - `name` is snake_case and unique across all extensions. `description` says what it returns and when to use it.
   - Parameters are TypeBox (`Type.Object`, `Type.String`, `Type.Optional`, `Type.Array`). Use `StringEnum([...])` for choices and list them in `enums` with an `example`.
   - Return `toolText(text, details)` for the model; `details` is JSON for the UI and traces. Return `toolError(message, [fixes])` for a failure the model can act on; throw only for bugs.
   - `replay: "safe"` only when running it twice is harmless (reads). Leave it out for side effects: after a crash the model gets "interrupted" instead of a second effect.
   - Secrets: `process.env.MY_KEY`, from the codebase root `.env`. Add the key name to the user's `.env` themselves, never print it.
   - Factory services are on `deps`: `deps.pages`, `deps.cron`, `deps.settings`, `deps.traces`, `deps.ui({ action: "toast", text })`, `deps.agent()`, `deps.log`.
3. **Register it** in the extension's `tools: [...]` array (`harness_engineering/<extension>/<extension>.ts`).
4. **Teach it** in the extension's `prompt.md`: one or two lines on when to use it and what never to do with it. Prompts are read before every request.
5. **Check**: `cd .tsf/apps/tsf-server && npx tsc -p .`, then `just tsf test all`.
6. **Load it**: `just tsf restart`. Confirm with `tsf tools` (it lists the tool as on) and Settings > Tools.
7. **Use it once for real**: `tsf send "Use status_page to check GitHub and tell me in one sentence." --wait 120`, then `tsf traces` to see the call, its duration and the run's cost.

## Parity

Agentic access parity: everything the UI can do, an agent tool can do. A tool for a new UI control ships with the control, plus a row in the table in [terminology.md](terminology.md). Anything a tool changes that the UI shows (pages, cron, settings) goes through the factory services on `deps`, which stream the change to every open browser. A tool that writes `settings.json` or `tsf.sqlite` directly bypasses validation and the stream: do not.

## Faux model (optional)

To exercise the tool in free tests, add a rule to `harness_engineering/factory/faux.ts` that answers a phrase with `call("status_page", { service: "github" })`, then assert on it in `apps/tsf-server/tests/factory.test.ts`.
