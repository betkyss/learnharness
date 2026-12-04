# Traces, costs and tokens

Every input to the agent is a **run**: a chat message, a cron run or a page button. Every model answer and tool result inside it is a **step**. A projector writes both from the agent's committed history into `tsf.sqlite`, so nothing is sampled and a restart loses nothing.

## Read it

- **UI**: Settings > Traces (`O`). Stat cards for the period (spend, tokens in and out, tool calls, errors, average run), spend by model tier, calls by tool, and every run; click a run for its steps. Search matches prompts, answers and tool names. Time range and source filters.
- **CLI**:

```bash
tsf traces                         # last 24 h: totals and the 20 newest runs
tsf traces --hours 168 --source cron
tsf traces --q "deploy"
tsf traces 412                     # one run, step by step
```

- **Agent**: `tsf_traces`, so "what did you spend this week" is answered from records.
- **Top bar**: spend today.

## Query it

`.tsf/apps/tsf-server/.data/tsf.sqlite`, read only while the server runs:

```bash
sqlite3 -readonly .tsf/apps/tsf-server/.data/tsf.sqlite \
  "SELECT date(started_at/1000,'unixepoch','localtime') day, source, COUNT(*) runs, ROUND(SUM(cost),4) cost FROM runs GROUP BY day, source ORDER BY day DESC LIMIT 14"
```

| Table | Columns |
|---|---|
| `runs` | `id` (the input entry), `source` (chat, cron, page), `label`, `prompt`, `started_at`, `ended_at`, `status`, `turns`, `tool_calls`, `errors`, `input`, `output`, `cache_read`, `cache_write`, `cost`, `models` (JSON) |
| `steps` | `id`, `run_id`, `kind` (model or tool), `name` (model id or tool), `at`, `duration_ms`, token columns, `cost`, `is_error`, `preview`, `args`, `thinking_chars`, `stop_reason` |
| `cron_runs` | `job_id`, `scheduled_for`, `at`, `status` (sent, queued, failed), `submission_id`, `error` |

Model ids in these tables are real; show them as tiers when you report to the user (`modelLabel` in `apps/shared/src/models.ts`).

## Costs worth watching

- Cache reads are the cheap part of input: a stable system prompt keeps them high.
- A frequent cron job's daily cost is runs per day times the cost of one run; check one run with `tsf traces --source cron`.
- `image_create` and `image_edit` cost a few cents per image. The cost is in the tool result and the server log (`tool.image_create`), not in traces spend.
