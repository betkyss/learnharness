# The classifier model

The classifier model answers typed questions about a state in about 300 ms for a fraction of a cent. Code owns numbers and side effects, the classifier model owns bounded judgments, the agent owns open work. The default model is Jev (TypeSafe's System One); the name in the factory stays the same whichever model answers.

## In the agent: `ask_classifier_model`

The `classifier` extension gives the agent `ask_classifier_model` (Settings > Harness to turn it off). It takes a `state` (text or JSON), optional `paths` (files loaded into the state) and up to 8 questions:

- `noul`: yes or no, answered as a probability
- `choice`: one of named `options` (id to "when it applies"); include an `other`
- `score`: ordered `levels`, lowest first

Good uses inside a factory: triage 50 changed files before reading three, label every log line of a cron sweep, decide which metrics moved enough to deserve a subagent. Ask the agent in plain words ("use the classifier model to sort these 40 issues by severity first"). Its cost comes back as the call's usage, so the run that made it holds it.

## In a job: `job.classify`

```ts
const verdict = await job.classify("worth-a-look", { changes }, {
  matters: { type: "noul", instructions: "Does anything in `changes` matter to the engineer?" },
});
if (verdict.answers.matters.type === "noul" && verdict.answers.matters.noul < 0.5) return { summary: "Nothing worth a look." };
```

The step is saved like every job step, and its cost shows on the step. See `jobs/member-1/pulse.ts`.

## In code and gates: `deps.classifier.ask`

```ts
const { answers } = await deps.classifier.ask({ log: line }, {
  severity: { type: "choice", instructions: "How bad is the event in `log`?", criteria: { info: "Routine", warning: "Degraded", incident: "Users are affected", other: null } },
}, { caller: "log watch" });
```

Every call made from code is recorded as an aux call (`aux_calls` in `tsf.sqlite`), so spend and Settings > Traces stay complete.

## From the CLI

```bash
tsf classify --state '{"log":"disk full"}' --question "incident:noul:Is the event in \`log\` an incident?" --question "sev:choice:How bad?:low=Routine,high=Users are affected"
```

## Setup

- Route: OpenRouter's decisions endpoint on `OPENROUTER_API_KEY`, or TypeSafe direct on `TYPESAFE_API_KEY` as the fallback (Codex and Antigravity subscriptions do not cover the classifier model). `tsf status` shows the backend.
- Model: `~typesafe/jev-latest`; `TSF_CLASSIFIER_MODEL` in the root `.env` picks another.
- `TSF_PROVIDER=faux` uses a deterministic mock: shapes match, judgments do not.
- Never use the classifier model for arithmetic, dates, counting or facts. Compute those in code and put them in the state.

For deeper work with the default model (gates, composite scores, calibration, images) use the `meta-jev` skill if it is installed.
