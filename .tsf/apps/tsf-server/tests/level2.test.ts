// Level 2 on the faux model: specialized subagents, durable jobs and cron jobs, the classifier model, user preferences,
// tool summaries and agent identity. Free, offline and deterministic, like factory.test.ts.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import {
  DEFAULT_STACK,
  TsfError,
  type CronStatus,
  type FactoryState,
  type JobRunInfo,
  type Page,
  type Preference,
  type PromptInfo,
  type Settings,
  type SubagentInfo,
  type ToolSummary,
  type ToolSummaryTotal,
  type TracesPage,
} from "@tsf/shared";
import { Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolText } from "#durable";
import { boot, send, tempDir } from "./boot.ts";

const until = async <T>(fn: () => Promise<T | undefined> | T | undefined, ms = 10_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error("Timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
};

test("subagents: the agent starts one with its own conversation and tier, and its spend shows in traces", async () => {
  const f = await boot();
  try {
    // subagent_run never blocks: the agent's turn ends with the id, and the answer comes back as a message from the subagent.
    const answer = await send(f.api, "start a subagent to research this");
    assert.match(answer.answer?.text ?? "", /Started sa-\d+ "Faux researcher"/);
    const sub = await until(async () => (await f.api.call<FactoryState>("state")).subagents.find((s) => s.status === "done"));
    assert.equal(sub.name, "Faux researcher");
    const transcript = await until(async () => {
      const text = JSON.stringify(await f.api.call("transcript"));
      return /Noted the subagent's answer/.test(text) ? text : undefined;
    });
    assert.match(transcript, /Finished: Faux answer from Faux researcher: done/, "the answer shows as a message from the subagent");
    assert.match(transcript, /Still running: none, this was your last running subagent/, "the report says which subagents are still at work");
    assert.equal(sub.model, "C");
    assert.equal(sub.parent.kind, "agent");
    assert.notEqual(sub.conversationId, f.factory.agent().conversationId, "a subagent works in its own conversation");
    const detail = await f.api.call<SubagentInfo & { items: { kind: string }[]; budget: string }>("subagentGet", { params: { id: sub.id } });
    assert.ok(detail.items.some((i) => i.kind === "assistant"), "its transcript is readable");
    assert.match(detail.budget, /of \$0\.05 spent/);
    const traces = await f.api.call<TracesPage>("traces", { query: { source: "subagent" } });
    assert.equal(traces.runs[0].label, "Faux researcher");
    const child = await f.factory.durable.harness.conversation(sub.conversationId as never, f.factory.durable.ctx);
    const agent = await child!.agent(f.factory.durable.ctx);
    assert.deepEqual(agent.extensions.map((e) => e.name), ["subagent", "coding-tools"]);
    assert.equal(agent.model?.modelId, f.factory.settings.get().models.stack.find((m) => m.grade === "C")?.model, "grade C from the stack");
  } finally {
    await f.close();
  }
});

test("subagents: tools are a subset, blocked extensions are refused, and code stops one at its time limit", async () => {
  const f = await boot();
  try {
    const narrow = await f.api.call<SubagentInfo>("subagentRun", {
      body: { name: "Reader", prompt: "Read the README and check budget.", extensions: ["coding"], tools: ["read"], waitMs: 10_000 },
    });
    assert.equal(narrow.status, "done");
    assert.match(narrow.result ?? "", /Spent \$0 of \$0\.25/, "check_spend answers from the subagent's own budget");
    const child = await f.factory.durable.harness.conversation(narrow.conversationId as never, f.factory.durable.ctx);
    assert.deepEqual((await child!.agent(f.factory.durable.ctx)).tools.map((t) => t.name).sort(), ["check_spend", "check_time", "read"]);
    await assert.rejects(f.api.call("subagentRun", { body: { name: "Boss", prompt: "x", extensions: ["tsf"] } }), (e: TsfError) => e.status === 400 && /cannot run the "tsf" extension/.test(e.message));
    await assert.rejects(f.api.call("subagentRun", { body: { name: "Writer", prompt: "x", tools: ["write"], extensions: ["pages"] } }), (e: TsfError) => e.status === 400 && /Not available/.test(e.message));
    await assert.rejects(f.api.call("subagentRun", { body: { name: "", prompt: "x" } }), (e: TsfError) => e.status === 400);
    // At the time limit: one last turn with tools off, so a subagent mid-call still answers.
    const sleeper = await f.api.call<SubagentInfo>("subagentRun", { body: { name: "Sleeper", prompt: "Take your time.", maxMinutes: 0.02, waitMs: 15_000 } });
    assert.equal(sleeper.status, "done", sleeper.result);
    assert.equal(sleeper.stopReason, "time");
    assert.match(sleeper.result ?? "", /Faux last answer/);
    // One stuck in a long call is cut off at the limit, and still answers in its last turn.
    const started = Date.now();
    const deep = await f.api.call<SubagentInfo>("subagentRun", { body: { name: "Deep sleeper", prompt: "Take your time.", maxMinutes: 0.02, waitMs: 15_000 } });
    assert.equal(deep.status, "done", deep.result);
    assert.equal(deep.stopReason, "time");
    assert.match(deep.result ?? "", /Faux last answer/);
    assert.ok(Date.now() - started < 10_000, "the 30 second call was ended, not waited out");
    const prompt = await f.factory.agent().prompt();
    assert.ok(!prompt.sections.some((s) => s.key === "subagent"), "the subagent basics never reach the factory agent");
    assert.ok(!(await f.api.call<FactoryState>("state")).extensions.some((e) => e.name === "subagent"), "nor the harness list");
  } finally {
    await f.close();
  }
});

// Test jobs live in temp dirs outside this package, where #jobs does not resolve: they import it by path.
const JOBS_API = pathToFileURL(join(import.meta.dirname, "../src/jobs/index.ts")).href;
const JOB = (body: string) => `import { appendFileSync, existsSync } from "node:fs";
import { defineJob } from ${JSON.stringify(JOBS_API)};
export default defineJob(${body});
`;

test("jobs: a job file runs code, classifier, subagent and agent steps, and its run reads back step by step", async () => {
  const jobs = tempDir("tsf-jobs-");
  writeFileSync(
    join(jobs, "brief.ts"),
    JOB(`{
  name: "Brief",
  description: "A test job with every kind of step.",
  async run(job) {
    const n = await job.step("count", () => 41 + 1, { note: (v) => "counted " + v });
    const verdict = await job.classify("worth-it", { n }, { big: { type: "noul", instructions: "Is \`n\` big?" } });
    const [a, b] = await Promise.all([
      job.subagent("dig-a", { name: "Digger A", prompt: "Dig A.", model: "C" }),
      job.subagent("dig-b", { name: "Digger B", prompt: "Dig B.", model: "C" }),
    ]);
    const reply = await job.agent("write", "## Purpose\\n\\nSay done.\\n\\n## Definition Of Done\\n\\n- One sentence.");
    return { summary: "Brief done", n, big: verdict.answers.big.type, answers: [a.result, b.result], reply: reply.text };
  },
}`),
  );
  writeFileSync(join(jobs, "broken.ts"), "export default 42;\n");
  const f = await boot(undefined, { jobsDir: jobs });
  try {
    const list = await f.api.call<{ id: string; error?: string }[]>("jobList");
    assert.deepEqual(list.map((j) => j.id), ["brief", "broken"]);
    assert.match(list.find((j) => j.id === "broken")!.error ?? "", /defineJob/);
    const run = await f.api.call<JobRunInfo>("jobRun", { params: { id: "brief" }, body: { waitMs: 20_000 } });
    assert.equal(run.status, "done", run.error);
    assert.equal(run.summary, "Brief done");
    assert.deepEqual(run.steps.map((s) => [s.key, s.kind, s.status]).sort(), [
      ["count", "code", "done"],
      ["dig-a", "subagent", "done"],
      ["dig-b", "subagent", "done"],
      ["worth-it", "classify", "done"],
      ["write", "agent", "done"],
    ]);
    assert.equal(run.steps.find((s) => s.key === "count")?.note, "counted 42");
    assert.deepEqual((run.result as { answers: string[] }).answers, ["Faux answer from Digger A: done.", "Faux answer from Digger B: done."]);
    assert.equal((run.result as { reply: string }).reply, "Job step done.");
    const subs = (await f.api.call<FactoryState>("state")).subagents.filter((s) => s.parent.kind === "job");
    assert.equal(subs.length, 2);
    assert.ok(subs.every((s) => !s.notify), "a job's subagents answer the job, not the agent");
    const traces = await f.api.call<TracesPage>("traces", { query: { source: "job" } });
    assert.equal(traces.runs[0].label, "Brief", "the agent step is traced as the job");
    await assert.rejects(f.api.call("jobRun", { params: { id: "nope" } }), (e: TsfError) => e.status === 400 && /No job "nope"/.test(e.message));
    await assert.rejects(f.api.call("jobRun", { params: { id: "broken" } }), (e: TsfError) => e.status === 400 && /does not load/.test(e.message));
  } finally {
    await f.close();
  }
});

test("jobs: the agent never waits on a run that needs it, and the run reports back when it ends", async () => {
  const jobs = tempDir("tsf-jobs-");
  writeFileSync(
    join(jobs, "rush.ts"),
    JOB(`{
  name: "Rush",
  description: "A code step, then a step for the agent.",
  async run(job) {
    const n = await job.step("count", () => 7);
    const reply = await job.agent("write", "## Purpose\\n\\nSay done.\\n\\n## Definition Of Done\\n\\n- One sentence.");
    return { summary: "Rush done", n, reply: reply.text };
  },
}`),
  );
  const f = await boot(undefined, { jobsDir: jobs });
  try {
    const started = Date.now();
    const answer = await send(f.api, "start job rush");
    assert.ok(Date.now() - started < 10_000, "jobs_run stops waiting when the run hands the agent a step");
    assert.match(answer.answer?.text ?? "", /waiting for you/);
    const run = await until(async () => (await f.api.call<FactoryState>("state")).jobRuns.find((r) => r.jobId === "rush" && r.status !== "running"));
    assert.equal(run.status, "done", run.error);
    assert.equal(run.summary, "Rush done");
    const report = await until(async () =>
      (await f.api.call<TracesPage>("traces", { query: { source: "job" } })).runs.find((r) => /^Run \d+ done: Rush done/.test(r.prompt) && r.status !== "running"),
    );
    assert.equal(report.label, "Rush", "the report comes from the job");
    const off = await f.api.call<JobRunInfo>("jobRun", { params: { id: "rush" }, body: { waitMs: 20_000 } });
    assert.equal(off.status, "done");
    await new Promise((r) => setTimeout(r, 300));
    const reports = (await f.api.call<TracesPage>("traces", { query: { source: "job" } })).runs.filter((r) => /^Run \d+ done/.test(r.prompt));
    assert.equal(reports.length, 1, "a run started outside the agent does not report to it");
  } finally {
    await f.close();
  }
});

test("jobs: a restart resumes a run at the step it was on, and a finished step never runs twice", async () => {
  const jobs = tempDir("tsf-jobs-");
  const marks = tempDir("tsf-marks-");
  writeFileSync(
    join(jobs, "slow.ts"),
    JOB(`{
  name: "Slow",
  description: "Counts its first step, then waits for a go file.",
  async run(job) {
    await job.step("first", () => { appendFileSync(${JSON.stringify(join(marks, "first.log"))}, "x"); return 1; });
    await job.step("second", async () => {
      while (!existsSync(${JSON.stringify(join(marks, "go"))})) await new Promise((r) => setTimeout(r, 50));
      return 2;
    });
    return { summary: "both steps" };
  },
}`),
  );
  const first = await boot(undefined, { jobsDir: jobs });
  const run = await first.api.call<JobRunInfo>("jobRun", { params: { id: "slow" } });
  await until(async () => (await first.api.call<JobRunInfo>("jobRunGet", { params: { id: run.id } })).steps.find((s) => s.key === "second"));
  await first.close();
  writeFileSync(join(marks, "go"), "");
  const second = await boot(first.data, { jobsDir: jobs });
  try {
    const done = await until(async () => {
      const r = await second.api.call<JobRunInfo>("jobRunGet", { params: { id: run.id } });
      return r.status === "done" ? r : undefined;
    });
    assert.equal(done.summary, "both steps");
    assert.equal(readFileSync(join(marks, "first.log"), "utf8"), "x", "the first step ran once across the restart");
  } finally {
    await second.close();
  }
});

test("cron: prompts and jobs stay apart, a job's suggested schedule shows off, and turning it on saves and runs it", async () => {
  const jobs = tempDir("tsf-jobs-");
  writeFileSync(join(jobs, "nightly.ts"), JOB(`{ name: "Nightly", description: "Says hi.", schedule: "0 2 * * *", run: () => ({ summary: "hi" }) }`));
  const f = await boot(undefined, { jobsDir: jobs });
  try {
    let entries = await f.api.call<CronStatus[]>("cronList");
    const nightly = entries.find((e) => e.id === "nightly")!;
    assert.equal(nightly.kind, "job");
    assert.equal(nightly.suggested, true);
    assert.equal(nightly.enabled, false);
    assert.equal(nightly.jobInfo?.name, "Nightly");
    assert.ok(entries.filter((e) => e.kind === "prompt").every((e) => e.prompt), "cron prompts keep their prompt");
    assert.ok(!(await f.api.call<Settings>("settingsGet")).cron.some((c) => c.id === "nightly"), "a suggestion is not in settings.json");
    await f.api.call("cronUpdate", { params: { id: "nightly" }, body: { enabled: true, schedule: "* * * * *" } });
    const saved = (await f.api.call<Settings>("settingsGet")).cron.find((c) => c.id === "nightly");
    assert.deepEqual(saved, { id: "nightly", name: "Nightly", schedule: "* * * * *", prompt: "", job: "nightly", enabled: true });
    f.factory.cron.start(
      async (j, at, requestId) => f.factory.agent().sendCron(j, at, requestId),
      (j, requestId) => ({ runId: f.factory.jobs.run(j.job!, { trigger: "cron", request: requestId }).id }),
    );
    f.factory.cron.stop();
    const now = Date.now();
    for (let i = 0; i < 2; i++) {
      (f.factory.cron as unknown as { cursor: number }).cursor = now - 61_000;
      await f.factory.cron.tick(now);
    }
    const runs = await f.api.call<JobRunInfo[]>("jobRuns", { query: { job: "nightly" } });
    assert.equal(runs.length, 1, "one due time runs once");
    assert.equal(runs[0].trigger, "cron");
    entries = await f.api.call<CronStatus[]>("cronList");
    assert.equal(entries.find((e) => e.id === "nightly")?.lastRun?.jobRunId, runs[0].id);
    await assert.rejects(f.api.call("cronCreate", { body: { name: "Ghost", schedule: "0 * * * *", job: "ghost" } }), (e: TsfError) => e.status === 400 && /No job "ghost"/.test(e.message));
    const prompt = await f.api.call<CronStatus>("cronCreate", { body: { name: "Hourly note", schedule: "0 * * * *", prompt: "Say hi." } });
    assert.equal(prompt.job, undefined);
  } finally {
    await f.close();
  }
});

test("preferences: thumbs in a page stack, the agent saves its own, and eager ones load when a context starts", async () => {
  const f = await boot();
  try {
    const page = await f.api.call<Page>("pageCreate", { body: { title: "Report", html: '<div data-rate="Signups as a line chart">chart</div>' } });
    let rated = await f.api.call<{ preference: Preference }>("preferenceRate", { body: { pageId: page.id, text: "Signups as a line chart", weight: 1 } });
    assert.equal(rated.preference.source, "rating");
    rated = await f.api.call<{ preference: Preference }>("preferenceRate", { body: { pageId: page.id, text: "Signups as a line chart", weight: 3 } });
    assert.equal(rated.preference.weight, 3);
    assert.equal((await f.api.call<Preference[]>("preferenceList")).length, 1, "one preference per page and rated thing");
    await send(f.api, "remember I like short reports");
    const prefs = await f.api.call<Preference[]>("preferenceList");
    assert.deepEqual(prefs.map((p) => [p.text, p.weight, p.source]).sort(), [["Signups as a line chart", 3, "rating"], ["short reports", 2, "agent"]]);
    let prompt = await f.api.call<PromptInfo>("promptGet");
    assert.ok(!prompt.sections.some((s) => s.key === "preferences-loaded"), "new preferences wait for the next context");
    await f.api.call("preferenceLoad");
    prompt = await f.api.call<PromptInfo>("promptGet");
    const loaded = prompt.sections.find((s) => s.key === "preferences-loaded")!;
    assert.equal(loaded.source, "User preferences");
    assert.match(loaded.text, /\+3x Signups as a line chart \(rated in "Report"\)/);
    await f.api.call("preferenceCreate", { body: { text: "Explain charts in one line", weight: 1, load: "lazy", condition: "when building charts" } });
    await f.api.call("reset");
    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);
    await until(async () => /pref-\d+: when building charts/.test((await f.api.call<PromptInfo>("promptGet")).rendered));
    await assert.rejects(f.api.call("preferenceCreate", { body: { text: "x", weight: 0 } }), (e: TsfError) => e.status === 400 && /weight/.test(e.message));
    await assert.rejects(f.api.call("preferenceCreate", { body: { text: "x", weight: 1, load: "lazy" } }), (e: TsfError) => e.status === 400 && /condition/.test(e.message));
    await f.api.call("preferenceRate", { body: { pageId: page.id, text: "Signups as a line chart", weight: 0 } });
    assert.ok(!(await f.api.call<Preference[]>("preferenceList")).some((p) => p.source === "rating"), "weight 0 clears a rating");
    const report = await f.api.call<{ preference: Preference }>("preferenceRate", { body: { pageId: "report-1", pageTitle: "Daily report", text: "The funnel chart", weight: 2 } });
    assert.equal(report.preference.page?.title, "Daily report", "a frame that is not a page names itself");
    await assert.rejects(f.api.call("preferenceRate", { body: { pageId: "report-9", text: "x", weight: 1 } }), (e: TsfError) => e.status === 404);
  } finally {
    await f.close();
  }
});

test("identity, classifier and tool summary: the agent names itself, code asks the classifier, and tool calls get summed up", async () => {
  // This checks the shipped summary defaults, independent of the engineer's lines and custom prompt.
  const f = await boot(tempDir());
  try {
    await send(f.api, "name yourself");
    assert.equal((await f.api.call<Settings>("settingsGet")).agentName, "Faux");
    assert.match((await f.api.call<PromptInfo>("promptGet")).rendered, /Your name: Faux\./);
    await assert.rejects(f.api.call("settingsPatch", { body: { agentName: "x".repeat(41) } }), (e: TsfError) => e.status === 400);

    const result = await f.api.call<{ answers: Record<string, { type: string }>; model: string }>("classify", {
      body: { state: { log: "disk full" }, questions: [{ id: "incident", type: "noul", instructions: "Is `log` an incident?" }, { id: "sev", type: "choice", instructions: "How bad?", options: { low: "fine", high: "bad" } }] },
    });
    assert.equal(result.model, "classifier-mock");
    assert.deepEqual(Object.values(result.answers).map((a) => a.type), ["noul", "choice"]);
    await assert.rejects(f.api.call("classify", { body: { questions: [{ id: "x", type: "choice", instructions: "?", options: { a: "a" } }] } }), (e: TsfError) => e.status === 400);
    const traces = await f.api.call<TracesPage>("traces");
    assert.deepEqual(traces.stats.aux.byKind.map((k) => [k.kind, k.calls]), [["classifier", 1]]);
    assert.equal((await f.api.call<FactoryState>("state")).classifier.backend, "mock");

    await send(f.api, "run echo summed");
    const summaries = await until(async () => {
      const list = await f.api.call<ToolSummary[]>("toolSummaries");
      return list.length ? list : undefined;
    });
    assert.equal(summaries.at(-1)!.text, "Ran bash.");
    assert.equal(summaries.at(-1)!.callIds.length, 1);
    await f.api.call("extensionSet", { params: { name: "tool-summary" }, body: { enabled: false } });
    const before = (await f.api.call<ToolSummary[]>("toolSummaries")).length;
    await send(f.api, "run echo unsummed");
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await f.api.call<ToolSummary[]>("toolSummaries")).length, before, "off means no summaries");
    await assert.rejects(f.api.call("settingsPatch", { body: { toolSummary: { every: 11 } } }), (e: TsfError) => e.status === 400);
    assert.equal((await f.api.call<Settings>("settingsPatch", { body: { toolSummary: { every: 3 }, subagents: { maxSpend: 0.5 } } })).toolSummary.every, 3);
    const total = await f.api.call<ToolSummaryTotal>("toolSummaryTotal");
    assert.equal(total.count, before, "the total counts every summary");

    // Lines are display only; one custom prompt is kept beside the default, and custom picks which one runs.
    assert.equal((await f.api.call<Settings>("settingsGet")).toolSummary.lines, 1);
    assert.equal((await f.api.call<Settings>("settingsPatch", { body: { toolSummary: { lines: 3 } } })).toolSummary.lines, 3);
    await assert.rejects(f.api.call("settingsPatch", { body: { toolSummary: { lines: 6 } } }), (e: TsfError) => e.status === 400);
    await assert.rejects(f.api.call("settingsPatch", { body: { toolSummary: { custom: true } } }), (e: TsfError) => e.status === 400, "no custom prompt to run");
    let ts = (await f.api.call<Settings>("settingsPatch", { body: { toolSummary: { prompt: "Say what ran.", custom: true } } })).toolSummary;
    assert.deepEqual([ts.prompt, ts.custom], ["Say what ran.", true]);
    ts = (await f.api.call<Settings>("settingsPatch", { body: { toolSummary: { custom: false } } })).toolSummary;
    assert.deepEqual([ts.prompt, ts.custom], ["Say what ran.", false], "the default runs and the custom prompt is kept");
    ts = (await f.api.call<Settings>("settingsPatch", { body: { toolSummary: { custom: true } } })).toolSummary;
    ts = (await f.api.call<Settings>("settingsPatch", { body: { toolSummary: { prompt: "" } } })).toolSummary;
    assert.deepEqual([ts.prompt, ts.custom], ["", false], "deleting the custom prompt goes back to the default");
    await assert.rejects(f.api.call("settingsPatch", { body: { subagents: { maxSpend: 0 } } }), (e: TsfError) => e.status === 400);
  } finally {
    await f.close();
  }
});

test("the template's own jobs load: Pulse suggests a schedule and runs on the mock classifier", async () => {
  const dir = join(import.meta.dirname, "../jobs");
  assert.ok(existsSync(join(dir, "pulse.ts")));
  const f = await boot(undefined, { jobsDir: dir });
  try {
    const pulse = (await f.api.call<{ id: string; schedule?: string; error?: string }[]>("jobList")).find((j) => j.id === "pulse");
    assert.equal(pulse?.error, undefined);
    assert.equal(pulse?.schedule, "*/30 * * * *");
    const run = await f.api.call<JobRunInfo>("jobRun", { params: { id: "pulse" }, body: { waitMs: 20_000 } });
    assert.equal(run.status, "done", run.error);
    assert.ok(run.steps.some((s) => s.key === "read-changes" && s.status === "done"));
  } finally {
    await f.close();
  }
});

// The job dir must exist for a jobs test that writes files after boot: keep the helper honest.
test("boot without a jobs dir lists no jobs", async () => {
  const f = await boot();
  try {
    mkdirSync(join(f.data, "elsewhere"), { recursive: true });
    assert.deepEqual(await f.api.call("jobList"), []);
  } finally {
    await f.close();
  }
});

test("tools take an array or object field sent as a JSON string, and leave other strings to validation", () => {
  const tool = defineAppTool({
    name: "t",
    description: "t",
    parameters: Type.Object({ list: Type.Array(Type.Object({ id: Type.String() })), name: Type.Optional(Type.String()) }),
    execute: async () => toolText("ok"),
  });
  const prepare = tool.prepareArguments!;
  assert.deepEqual(prepare({ list: '[{"id":"a"}]', name: "[1]" }), { list: [{ id: "a" }], name: "[1]" });
  assert.deepEqual(prepare({ list: "not json" }), { list: "not json" });
  assert.deepEqual(prepare({ list: '{"id":"a"}' }), { list: '{"id":"a"}' }, "an object is not an array");
});

test("pages as a running factory's list: tag, headline and the run that made it, a label, no folders, a brand and the component stash", async () => {
  const f = await boot();
  try {
    await send(f.api, "build me a dashboard page");
    let page = await f.api.call<Page>("pageGet", { params: { id: "hello" } });
    assert.ok(page.made && page.made.runId > 0, "the page records the run that wrote it");
    page = f.factory.pages.update("hello", { tag: "daily", headline: "Signups up 35%, led by one channel" }, "agent");
    assert.equal(page.tag, "daily");
    assert.equal(page.headline, "Signups up 35%, led by one channel");
    const again = f.factory.pages.create({ title: "Hello", html: "<p>2</p>" }, "agent");
    assert.equal(again.id, "hello-2", "a title already taken gets a number, so a feed holds many pages of one title");
    assert.throws(() => f.factory.pages.create({ id: "hello", title: "Hello", html: "<p>3</p>" }, "agent"), /already taken/);
    const settings = await f.api.call<Settings>("settingsPatch", { body: { pages: { label: "Reports", folders: false }, brand: { icon: '<svg viewBox="0 0 32 32"><rect width="32" height="32"/></svg>' } } });
    assert.deepEqual(settings.pages, { label: "Reports", folders: false });
    assert.match(settings.brand.icon, /^<svg/);
    await assert.rejects(f.api.call("settingsPatch", { body: { brand: { favicon: "<svg><script>x</script></svg>" } } }), (e: TsfError) => e.status === 400);
    await assert.rejects(f.api.call("settingsPatch", { body: { pages: { label: "" } } }), (e: TsfError) => e.status === 400);
    const parts = await f.api.call<{ name: string; builtIn: boolean }[]>("componentList");
    for (const name of ["hero-number", "stat-row", "trend-chart", "funnel", "insight-card"]) assert.ok(parts.some((c) => c.name === name && c.builtIn), `${name} ships built in`);
    await f.api.call("componentSave", { params: { name: "funnel-by-device" }, body: { description: "The upgrade funnel, one bar row per device.", html: '<div class="card" data-rate="[[what]]">[[rows]]</div>' } });
    assert.ok((await f.api.call<{ name: string; builtIn: boolean }[]>("componentList")).some((c) => c.name === "funnel-by-device" && !c.builtIn));
    await assert.rejects(f.api.call("componentSave", { params: { name: "bad" }, body: { description: "x", html: "<div>{{slot}}</div>" } }), (e: TsfError) => e.status === 400 && /\[\[name\]\]/.test(e.message));
    await assert.rejects(f.api.call("componentDelete", { params: { name: "hero-number" } }), (e: TsfError) => e.status === 400 && /built in/.test(e.message));
    await f.api.call("componentDelete", { params: { name: "funnel-by-device" } });
  } finally {
    await f.close();
  }
});

test("job stats: compare a window with the one before it, and a step rate that needs enough people to count", async () => {
  const { compare, rateZ } = await import("#jobs");
  const flat = Array(35).fill(10);
  assert.equal(compare(flat).z, 0);
  const step = [...Array(28).fill(10), ...Array(7).fill(15)];
  const week = compare(step, 7, 28);
  assert.equal(week.recent, 15);
  assert.equal(Math.round(week.pct), 50);
  assert.ok(week.z > 2, "a clear step up is a move");
  const small = rateZ({ hits: 4, total: 4 }, { hits: 8, total: 12 });
  assert.equal(small.z, 0, "4 people is too few to call a move");
  assert.ok(Math.round(small.points) === 33);
  const real = rateZ({ hits: 3, total: 14 }, { hits: 10, total: 13 });
  assert.ok(real.z < -2, "3 of 14 against 10 of 13 is a real gap");
});
