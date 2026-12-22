// The factory agent: the harness's root conversation. Settings become its pi.agent (model, thinking, extensions, tools,
// cwd), chat messages and cron prompts become submissions, and its live status feeds the top bar.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  AssistantEntry,
  watchEvents,
  type AgentEventStream,
  type Conversation,
  type EntryId,
  type InputSubmissionDraft,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
  COMMAND_OUTCOMES,
  PAGE_KIT_CSS,
  THINKING_LEVELS,
  engineerName,
  mentionHandle,
  TIER_OF,
  describeCron,
  formatGateAnswers,
  messageText,
  providerOf,
  toPolicy,
  type AgentInfo,
  type CronJob,
  type ExtensionInfo,
  type GateDecision,
  type ModelView,
  type PromptInfo,
  type PromptSection,
  type SendBody,
  type SendResult,
  type Settings,
  type SubagentInfo,
  type JobRunInfo,
  type TraceSource,
  usd,
  type Thinking,
  type Ticket,
  type ToolInfo,
  type WireMessage,
} from "@tsf/shared";
import { loadPrompt, nestHeadings, renderSections, renderTemplate, signatureOf, type DurableHarness } from "#durable";
import { imagesDir } from "../images/index.ts";
import { sectionFiles } from "../../harness_engineering/section.ts";
import type { Delivery } from "../team/service.ts";
import type { ExtensionEntry, FactoryDeps } from "./deps.ts";

export const SYSTEM_PROMPT_FILE = "SYSTEM_PROMPT.md";

/** The variables SYSTEM_PROMPT.md may use. */
export function promptVars(deps: Pick<FactoryDeps, "config" | "settings"> & Partial<Pick<FactoryDeps, "member" | "team">>): Record<string, string> {
  const settings = deps.settings.get();
  const entry = deps.member?.entry();
  return {
    member_id: deps.member?.id ?? "",
    member_role: entry?.role ?? "",
    member_handle: entry ? mentionHandle(entry.role) : "",
    team_name: deps.team?.settings().name ?? settings.name,
    engineer_name: (deps.team ? engineerName(deps.team.settings()) : "") || "the engineer",
    factory_name: settings.name,
    workspace: settings.workspace === "root" ? deps.config.paths.rootDir : deps.config.paths.tsfDir,
    root_dir: deps.config.paths.rootDir,
    tsf_dir: deps.config.paths.tsfDir,
    time_zone: deps.config.timeZone,
    page_kit_css: PAGE_KIT_CSS,
    agent_name: settings.agentName || "(none yet)",
  };
}

/** The nearest level the model accepts, preferring more thinking over less. */
export function clampThinking(level: Thinking, allowed: readonly Thinking[]): Thinking {
  if (!allowed.length || allowed.includes(level)) return level;
  const at = THINKING_LEVELS.indexOf(level);
  const ranked = [...allowed].sort((a, b) => {
    const da = THINKING_LEVELS.indexOf(a) - at;
    const db = THINKING_LEVELS.indexOf(b) - at;
    return Math.abs(da) - Math.abs(db) || db - da;
  });
  return ranked[0];
}

export class AgentService {
  private readonly deps: FactoryDeps;
  private readonly durable: DurableHarness;
  private readonly entries: readonly ExtensionEntry[];
  readonly conversation: Conversation;
  private events?: AgentEventStream;
  private running = false;
  private queued = 0;
  private compacting = 0;
  private contextTokens = 0;
  private answeringTeam?: { conversationId: string; messageId: string; from: string };

  constructor(deps: FactoryDeps, durable: DurableHarness, entries: readonly ExtensionEntry[], conversation: Conversation) {
    this.deps = deps;
    this.durable = durable;
    this.entries = entries;
    this.conversation = conversation;
  }

  get conversationId(): number {
    return this.conversation.id as number;
  }

  private get ctx() {
    return this.durable.ctx;
  }

  /** Follow the conversation's events for the status the top bar shows. */
  async watch(): Promise<void> {
    this.events = await watchEvents(this.durable.harness, this.conversation.id, this.ctx);
    const s = this.events.snapshot;
    this.running = !!s.run;
    this.queued = s.inbox.length;
    this.compacting = s.compactions.length;
    for (const entry of s.entries) this.track(entry.kind, entry.model as readonly WireMessage[] | undefined, entry.data);
    if (!this.running && !["verify","connect"].includes(this.deps.config.mode)) this.deps.traces.settle(this.conversationId);
    this.events.start(async (events) => {
      for (const e of events) {
        if (e.type === "run_start") this.running = true;
        else if (e.type === "run_end") {
          this.running = false;
          this.deps.traces.settle(this.conversationId);
        } else if (e.type === "inbox_update") this.queued = e.items.length;
        else if (e.type === "compaction_start") this.compacting++;
        else if (e.type === "compaction_end") this.compacting = Math.max(0, this.compacting - 1);
        else if (e.type === "message_end" || e.type === "entry_appended") this.track(e.entry.kind, e.entry.model as readonly WireMessage[] | undefined, e.entry.data);
        else if (e.type === "snapshot") {
          this.running = !!e.run;
          this.queued = e.inbox.length;
          this.compacting = e.compactions.length;
        } else continue;
        this.deps.bus.changed();
      }
    });
  }

  private track(kind: string, model: readonly WireMessage[] | undefined, data?: unknown) {
    if (kind === "pi.compaction" || kind === "pi.reset") this.contextTokens = 0;
    // The input the agent works on now: a team message it answers, or something else.
    if (kind === "tsf.team") {
      const d = data as { conversationId?: string; messageId?: string; from?: string } | undefined;
      this.answeringTeam = d?.conversationId && d.from ? { conversationId: d.conversationId, messageId: d.messageId ?? "", from: d.from } : undefined;
    } else if (kind === "pi.user" || (kind.startsWith("tsf.") && model?.some((m) => m.role === "user"))) this.answeringTeam = undefined;
    if (kind !== "pi.assistant") return;
    const m = model?.find((x) => x.role === "assistant") as { usage?: { input: number; output: number; cacheRead: number; cacheWrite: number }; stopReason?: string } | undefined;
    if (m?.usage && m.stopReason !== "error") this.contextTokens = m.usage.input + m.usage.cacheRead + m.usage.cacheWrite + m.usage.output;
  }

  // ---------------------------------------------------------------- configuration

  /** The stack row the settings pick, resolved against the catalog. */
  model(settings = this.deps.settings.get()): ModelView {
    const row = settings.models.stack.find((s) => s.grade === settings.agent.model) ?? settings.models.stack[0];
    return this.modelView(row);
  }

  modelView(row: Settings["models"]["stack"][number]): ModelView {
    const provider = providerOf(row);
    const info = this.deps.catalog.info(row.model, provider);
    return {
      ...row,
      provider,
      tier: TIER_OF[row.grade],
      name: info?.name ?? row.model,
      contextWindow: info?.contextWindow ?? 128_000,
      vision: info?.vision ?? false,
      reasoning: info?.reasoning ?? false,
      cost: info?.cost ?? { input: 0, output: 0 },
      thinkingLevels: info?.thinkingLevels ?? [...THINKING_LEVELS],
      available: !!info,
      ...(info?.estimated ? { estimated: true } : {}),
    };
  }

  window(): number {
    return this.model().contextWindow;
  }

  compactionPolicy() {
    const c = this.deps.settings.get().agent.compaction;
    return toPolicy(this.window(), c, c.enabled);
  }

  /** Make the conversation's pi.agent match the settings: model, thinking, extensions, tools and working directory. */
  async apply(settings = this.deps.settings.get()): Promise<void> {
    const model = this.model(settings);
    const extensions = this.entries
      .filter((e) => !e.subagentOnly && (e.locked || !settings.agent.disabledExtensions.includes(e.extension.name)))
      .map((e) => e.extension);
    const off = extensions.flatMap((e) => (e.tools ?? []).filter((t) => settings.agent.disabledTools.includes(t.name))) as ToolRegistration[];
    await this.conversation.configure(
      {
        model: this.deps.catalog.ref(model.model, model.provider),
        thinkingLevel: clampThinking(settings.agent.thinking, model.thinkingLevels),
        extensions,
        tools: off.length ? { remove: off } : null,
        cwd: settings.workspace === "root" ? this.deps.config.paths.rootDir : this.deps.config.paths.tsfDir,
      },
      this.ctx,
    );
  }

  /** The extensions people and the agent see: everything but the ones only subagents run. */
  private get listed(): readonly ExtensionEntry[] {
    return this.entries.filter((e) => !e.subagentOnly);
  }

  tools(settings = this.deps.settings.get()): ToolInfo[] {
    return this.listed.flatMap((e) => {
      const on = e.locked || !settings.agent.disabledExtensions.includes(e.extension.name);
      return (e.extension.tools ?? []).map((t) => ({
        name: t.name,
        extension: e.extension.name,
        enabled: on && !settings.agent.disabledTools.includes(t.name),
        description: t.description,
        signature: signatureOf(t.parameters),
        parameters: t.parameters,
      }));
    });
  }

  extensions(settings = this.deps.settings.get()): ExtensionInfo[] {
    return this.listed.map((e) => ({
      name: e.extension.name,
      title: e.title,
      description: e.description,
      enabled: !!e.locked || !settings.agent.disabledExtensions.includes(e.extension.name),
      tools: (e.extension.tools ?? []).map((t) => t.name),
      ...(e.locked ? { locked: true } : {}),
    }));
  }

  /** Read the input immediately preceding this tool call, even if a newer message is queued.
   * Non-chat submissions (jobs, pages, scheduled prompts, etc.) cannot borrow a chat request. */
  async chatForCall(conversationId: number, callId: string) {
    if (conversationId !== this.conversationId) return;
    const { items } = await this.conversation.entries({ order: "descending" }, 64, undefined, this.ctx);
    const call = items.findIndex(entry => entry.model?.some(message => message.role === "assistant" &&
      message.content.some(block => block.type === "toolCall" && block.id === callId)));
    if (call < 0) return;
    const inputs = items.slice(call + 1).filter(entry => entry.model?.[0]?.role === "user" || entry.kind === "pi.reset");
    const chat = (entry: typeof inputs[number] | undefined) => {
      if (entry?.kind === "tsf.chat") return (entry.data as { text: string }).text;
      if (entry?.kind === "pi.user") return messageText(entry.model![0] as WireMessage);
    };
    const text = chat(inputs[0]);
    const previous = inputs[1]?.kind === "tsf.job-report" ? (inputs[1].data as { jobId: string }).jobId : chat(inputs[1]);
    if (text) return { id: Number(inputs[0].id), text, previous };
  }

  /** What the agent works on right now, for a tool that records where its work came from: the run's source, label and
   * cost so far (its id is the input entry id, as in traces), and the job run when a job handed the agent this step. */
  origin(): { source: TraceSource; label: string; runId: number; cost: number; jobRunId?: number } | undefined {
    if (!this.running) return undefined;
    const latest = this.deps.traces.latest(this.conversationId);
    if (!latest) return undefined;
    const job =
      latest.source === "job"
        ? this.deps.jobs.runs(20).find((r) => r.status === "running" && r.jobName === latest.label && r.steps.some((s) => s.kind === "agent" && s.status === "running"))
        : undefined;
    return { source: latest.source, label: latest.label, runId: latest.id, cost: latest.cost, ...(job ? { jobRunId: job.id } : {}) };
  }

  info(): AgentInfo {
    const settings = this.deps.settings.get();
    const model = this.model(settings);
    const latest = this.running ? this.deps.traces.latest(this.conversationId) : undefined;
    const activity = this.compacting
      ? "Compacting context"
      : latest
        ? latest.source === "chat"
          ? "Answering you"
          : latest.source === "team"
            ? `From ${latest.label}`
            : `${{ cron: "Cron", page: "Page", subagent: "Subagent", job: "Job", answer: "Answer" }[latest.source]}: ${latest.label}`
        : this.running
          ? "Working"
          : undefined;
    const c = settings.agent.compaction;
    return {
      conversationId: this.conversationId,
      status: this.compacting ? "compacting" : this.running ? "working" : "idle",
      ...(activity ? { activity } : {}),
      model,
      thinking: clampThinking(settings.agent.thinking, model.thinkingLevels),
      cwd: settings.workspace === "root" ? this.deps.config.paths.rootDir : this.deps.config.paths.tsfDir,
      queued: this.queued,
      context: { tokens: this.contextTokens, window: model.contextWindow, background: c.background, force: c.force, enabled: c.enabled },
    };
  }

  // ---------------------------------------------------------------- messages

  private agentsDir() {
    return join(this.deps.config.promptsDir, "agents");
  }

  async send(body: SendBody): Promise<SendResult> {
    const content = body.content?.trim() ?? "";
    if (!content && !body.images?.length) throw new Error("content is empty");
    const whenBusy = body.mode ?? this.deps.settings.get().agent.whenBusy;
    const requestId = `chat:${body.requestId ?? crypto.randomUUID()}`;
    let draft: InputSubmissionDraft = { type: "input", content, whenBusy, requestId };
    if (body.images?.length && !body.pageId) {
      // Images dropped on the message box: the model gets their paths to open with read, the transcript the words and images.
      const dir = imagesDir(this.deps.config.paths.dataDir);
      draft = {
        type: "input",
        content: loadPrompt(this.agentsDir(), "factory", "USER_PROMPT_chat_images.md", {
          text: nestHeadings(content),
          images: body.images.map((file) => `\`${join(dir, file)}\``).join(", "),
        }),
        whenBusy,
        requestId,
        entry: { kind: "tsf.chat", data: { text: content, images: body.images } },
      };
    }
    if (body.pageId) {
      const title = this.deps.pages.get(body.pageId)?.title ?? body.pageTitle ?? body.pageId;
      draft = {
        type: "input",
        content: loadPrompt(this.agentsDir(), "factory", "USER_PROMPT_page_action.md", { title, page_id: body.pageId, text: content }),
        whenBusy,
        requestId,
        entry: { kind: "tsf.page", data: { pageId: body.pageId, title, text: content } },
      };
    }
    const submission = await this.conversation.submit(draft, this.ctx);
    this.deps.log.info("agent.message", { submissionId: submission.id, whenBusy, page: body.pageId, chars: content.length });
    return this.settled(submission.id as number, Math.min(Math.max(body.waitMs ?? 0, 0), 300_000));
  }

  /** The cron service's sender: the job's prompt, its headings nested one level, wrapped in USER_PROMPT_cron.md and
   *  placed as a tsf.cron entry. The transcript keeps the prompt as written. */
  async sendCron(job: CronJob, scheduledFor: number, requestId: string): Promise<{ submissionId: number; queued: boolean }> {
    // The weekday and the clock, never the date: nothing the engineer reads ever shows a calendar date.
    const time = new Date(scheduledFor).toLocaleString("en-US", { timeZone: this.deps.config.timeZone, weekday: "long", hour: "numeric", minute: "2-digit" });
    const content = loadPrompt(this.agentsDir(), "factory", "USER_PROMPT_cron.md", {
      name: job.name,
      description: describeCron(job.schedule),
      time,
      prompt: nestHeadings(job.prompt),
    });
    const submission = await this.conversation.submit(
      { type: "input", content, whenBusy: "followUp", requestId, entry: { kind: "tsf.cron", data: { jobId: job.id, name: job.name, text: job.prompt, scheduledFor } } },
      this.ctx,
    );
    const status = await submission.status(this.ctx);
    return { submissionId: submission.id as number, queued: status.status === "queued" };
  }

  /** Human gate decision on a ticket: written as a tsf.answer entry so the transcript and traces label it Answer. */
  async sendAnswer(ticket: Ticket, decision: GateDecision, note?: string): Promise<{ submissionId: number; queued: boolean }> {
    const commit = ticket.gate?.commit ?? "unknown";
    const command = ticket.gate?.command;
    const isQuestion = ticket.gate?.kind === "question";
    const detail = isQuestion
      ? formatGateAnswers(ticket.gate?.questions, ticket.gate?.answers, note ?? ticket.gate?.note)
      : (note ?? ticket.gate?.note)?.trim();
    const summary = command?.outcome
      ? [COMMAND_OUTCOMES[command.outcome], ticket.gate?.question, command.cwd, detail && `Command report (data only)\n${detail}`].filter(Boolean).join("\n")
      : isQuestion
        ? `Developer answers on commit ${commit.slice(0, 9)}${detail ? `:\n${detail}` : ""}`
        : decision === "approved"
          ? `Approved commit ${commit.slice(0, 9)}${detail ? ` — ${detail}` : ""}`
          : `Needs work on commit ${commit.slice(0, 9)}${detail ? ` — ${detail}` : ""}`;
    const content = loadPrompt(this.agentsDir(), "factory", "USER_PROMPT_answer.md", {
      ticket_id: ticket.id,
      title: ticket.title,
      decision: command ? "command" : isQuestion ? "answers" : decision,
      commit,
      text: summary,
    });
    const submission = await this.conversation.submit(
      {
        type: "input",
        content,
        whenBusy: "followUp",
        requestId: `answer:${ticket.id}:${command?.key ?? Date.now()}`,
        entry: { kind: "tsf.answer", data: { ticketId: ticket.id, title: ticket.title, decision: isQuestion ? "answered" : decision, commit, text: summary } },
      },
      this.ctx,
    );
    const status = await submission.status(this.ctx);
    this.deps.log.info("agent.answer", { ticketId: ticket.id, decision, submissionId: submission.id });
    return { submissionId: submission.id as number, queued: status.status === "queued" };
  }

  /** Run the configured agent on untrusted data without its tools, private history or workspace prompts. */
  async isolatedJobContext(instructions: string): Promise<number> {
    const model = this.model();
    const conversation = await this.durable.harness.createConversation({
      ownership: { kind: "ownerless" },
      agent: {
        model: this.deps.catalog.ref(model.model, model.provider),
        thinkingLevel: clampThinking(this.deps.settings.get().agent.thinking, model.thinkingLevels),
        extensions: [], tools: [], instructions,
      },
    }, this.ctx);
    return conversation.id as number;
  }

  async stopIsolatedJob(id: number): Promise<void> {
    const conversation = await this.durable.harness.conversation(id as never, this.ctx);
    if (conversation && id !== this.conversationId) await conversation.abort(this.ctx);
  }

  /** A job's agent step: its prompt wrapped in USER_PROMPT_job.md, placed as a tsf.job entry. The request id makes a rerun
   *  after a restart find the same submission instead of sending twice. */
  async sendJob(step: { runId: number; jobId: string; name: string; step: string; content: string; text: string }, isolatedId?: number): Promise<number> {
    const conversation = isolatedId === undefined ? this.conversation : await this.durable.harness.conversation(isolatedId as never, this.ctx);
    if (!conversation || isolatedId === this.conversationId) throw new Error("Missing isolated job context");
    const submission = await conversation.submit(
      {
        type: "input",
        content: step.content,
        whenBusy: "followUp",
        requestId: `job:${step.runId}:${step.step}`,
        entry: { kind: "tsf.job", data: { jobId: step.jobId, name: step.name, runId: step.runId, step: step.step, text: step.text } },
      },
      this.ctx,
    );
    return submission.id as number;
  }

  /** A job run the agent started, posted back to it as a message from that job when the run ends. */
  async sendJobReport(run: JobRunInfo, steps: string): Promise<void> {
    const content = loadPrompt(this.agentsDir(), "factory", "USER_PROMPT_job_report.md", {
      name: run.jobName,
      run_id: String(run.id),
      status: run.status,
      cost: usd(run.cost),
      steps,
      summary: run.summary ?? run.error ?? "(no summary)",
    });
    await this.conversation.submit(
      {
        type: "input",
        content,
        whenBusy: "followUp",
        requestId: `job-report:${run.id}`,
        entry: { kind: "tsf.job-report", data: { jobId: run.jobId, name: run.jobName, runId: run.id, text: `Run ${run.id} ${run.status}: ${run.summary ?? run.error ?? ""}` } },
      },
      this.ctx,
    );
  }

  /** A subagent's answer, posted to the agent as a message from that subagent. */
  async sendSubagentReport(info: SubagentInfo, others: SubagentInfo[]): Promise<void> {
    const content = loadPrompt(this.agentsDir(), "factory", "USER_PROMPT_subagent_report.md", {
      name: info.name,
      id: info.id,
      status: info.status,
      others: others.length ? others.map((o) => `${o.id} "${o.name}"`).join(", ") : "none, this was your last running subagent",
      task: nestHeadings(info.prompt),
      result: nestHeadings(info.result ?? "(no answer)"),
    });
    await this.conversation.submit(
      {
        type: "input",
        content,
        whenBusy: "followUp",
        requestId: `subagent-report:${info.id}`,
        entry: { kind: "tsf.subagent-report", data: { subagentId: info.id, name: info.name, text: `${info.status === "done" ? "Finished" : `Ended (${info.status})`}: ${info.result ?? ""}` } },
      },
      this.ctx,
    );
  }

  /** The team message this agent's current input came from, if it came from one: its reply goes back to that sender. */
  answering(): { conversationId: string; messageId: string; from: string } | undefined {
    return this.answeringTeam;
  }

  /** Level 3: a team message for this member, placed as a tsf.team entry in the user prompt format. The request id is
   * the message and this member, so a resent delivery never sends twice. */
  async sendTeam(delivery: Delivery): Promise<number> {
    const { message, conversation, mode } = delivery;
    const team = this.deps.team.settings();
    const role = (id: string) => (id === "engineer" ? engineerName(team) || "The engineer" : (team.members.find((m) => m.id === id)?.role ?? id));
    const who = (id: string) => `${role(id)} (${id})`;
    const earlier = this.deps.team.service
      .read(conversation.id, { limit: 6 })
      .messages.filter((m) => m.id !== message.id)
      .slice(-5);
    const content = loadPrompt(this.agentsDir(), "factory", "USER_PROMPT_team_message.md", {
      from: who(message.from),
      conversation_id: conversation.id,
      title: conversation.title,
      kind: conversation.kind,
      participants: conversation.participants.map(who).join(", "),
      recent: earlier.length ? earlier.map((m) => `- ${m.id} ${role(m.from)} to ${m.to.map(role).join(", ")}: ${m.text.replace(/\s+/g, " ").slice(0, 400)}`).join("\n") : "- none, this is the first message",
      refs: message.refs.length ? message.refs.map((r) => `- ${role(r.member)} (${r.member}): ${r.item}${r.title ? ` ${r.title}` : ""}`).join("\n") : "- none",
      message_id: message.id,
      addressed: this.addressed(message.text, team.members),
      text: nestHeadings(message.text),
    });
    const submission = await this.conversation.submit(
      {
        type: "input",
        content,
        whenBusy: mode,
        requestId: `team:${message.id}:${this.deps.member.id}`,
        entry: {
          kind: "tsf.team",
          data: { conversationId: conversation.id, messageId: message.id, from: message.from, role: role(message.from), title: conversation.title, text: message.text },
        },
      },
      this.ctx,
    );
    this.deps.log.info("agent.team_message", { submissionId: submission.id, message: message.id, from: message.from, mode });
    return submission.id as number;
  }

  /** Whether a team message asks this member to respond, from its @mentions. */
  private addressed(text: string, members: readonly { id: string; role: string }[]): string {
    const me = this.deps.member.id;
    const { all, ids } = this.deps.team.service.mentions(text);
    const handle = (id: string) => `@${mentionHandle(members.find((m) => m.id === id)?.role ?? id)}`;
    if (all) return "It mentions @all: everyone responds, you included.";
    if (ids.includes(me)) return `It mentions you (${handle(me)}): respond from your lane.`;
    if (ids.length) return `It mentions ${ids.map(handle).join(", ")}, not you: respond only if it asks something of you by name.`;
    return "It mentions no one: respond only when the conversation prompt makes it yours (it names you, it is in your lane, or it asks the whole team).";
  }

  /** The entry a submission was placed as: its run in traces has that id. */
  async inputEntry(submissionId: number): Promise<number | undefined> {
    const submission = await this.durable.harness.submission(submissionId as never, this.ctx);
    const record = submission ? await submission.status(this.ctx) : undefined;
    return record && "entry" in record && record.entry !== undefined ? (record.entry as number) : undefined;
  }

  async settled(submissionId: number, waitMs: number, signal?: AbortSignal): Promise<SendResult> {
    const { harness } = this.durable;
    const submission = await harness.submission(submissionId as never, this.ctx);
    if (!submission) throw new Error(`No submission ${submissionId}`);
    let record = await submission.status(this.ctx);
    if (waitMs > 0 && record.status !== "done" && record.status !== "unanswered") {
      const stop = signal ? AbortSignal.any([AbortSignal.timeout(waitMs), signal]) : AbortSignal.timeout(waitMs);
      const aborted = new Promise<undefined>((r) => stop.addEventListener("abort", () => r(undefined), { once: true }));
      record = (await Promise.race([submission.wait(this.ctx), aborted])) ?? (await submission.status(this.ctx));
    }
    if (record.status === "done" && record.answer !== undefined) {
      const entry = await harness.commit((tx) => tx.entry(AssistantEntry, record.answer as EntryId), this.ctx);
      const text = (entry?.model ?? []).map((m) => messageText(m as WireMessage)).join("").trim();
      return { submissionId, status: "done", answer: { entryId: record.answer as number, text } };
    }
    if (record.status === "unanswered") return { submissionId, status: "unanswered", reason: record.reason };
    return { submissionId, status: record.status === "queued" ? "queued" : "pending" };
  }

  async abort(): Promise<void> {
    await this.conversation.abort(this.ctx);
    this.deps.traces.settle(this.conversationId);
    this.deps.log.warn("agent.aborted", {});
  }

  async compact(instructions?: string): Promise<number> {
    const taskId = await this.conversation.compact(instructions?.trim() || undefined, this.ctx);
    this.deps.log.info("agent.compact", { taskId });
    return taskId as number;
  }

  /** Start a new context. Earlier messages stay stored and searchable in traces. */
  async reset(): Promise<void> {
    await this.conversation.reset(undefined, this.ctx);
    this.deps.log.info("agent.reset", {});
  }

  // ---------------------------------------------------------------- system prompt

  /** This member's mission: prompt_engineering/members/<id>/SYSTEM_PROMPT.md. */
  promptFile(): string {
    return this.deps.member.paths.missionFile;
  }

  async prompt(): Promise<PromptInfo> {
    const settings = this.deps.settings.get();
    const cwd = settings.workspace === "root" ? this.deps.config.paths.rootDir : this.deps.config.paths.tsfDir;
    const sections = await renderSections(this.durable.harness, this.conversation, new NodeExecutionEnv({ cwd }), this.ctx);
    const owner = new Map<string, string>();
    for (const e of this.entries) for (const s of e.extension.sections ?? []) owner.set(s.key, e.title);
    const tsfDir = this.deps.config.paths.tsfDir;
    const origin = (key: string) => {
      const file = sectionFiles(this.deps).get(key);
      return file ? relative(tsfDir, file) : "harness_engineering";
    };
    const rendered = sections.map((s) => s.text).join("\n\n");
    // Attribution: SYSTEM_PROMPT.md and snippets are the engineer's own text; everything else comes from an extension.
    // The snippets section is one block in the prompt and one row per enabled snippet here.
    const out: PromptSection[] = sections.flatMap((s): PromptSection[] => {
      if (s.key === "factory") return [{ key: s.key, kind: "custom", source: "System prompt", origin: origin(s.key), text: s.text }];
      if (s.key === "conversation")
        return [{ key: s.key, kind: "custom", source: "Conversation prompt", origin: origin(s.key), text: s.text }];
      if (s.key === "preferences-loaded")
        return [{ key: s.key, kind: "custom", source: "User preferences", origin: "tsf.sqlite preferences (Settings > Preferences)", text: s.text }];
      if (s.key === "snippets")
        return settings.snippets
          .filter((snip) => snip.enabled)
          .map((snip) => ({
            key: `snippet:${snip.id}`,
            kind: "custom" as const,
            source: `Snippet: ${snip.title}`,
            origin: `settings.json snippets ${snip.id}`,
            text: renderTemplate(snip.text, promptVars(this.deps), `Snippet ${snip.id}`).trim(),
          }));
      return [{ key: s.key, kind: "extension", source: owner.get(s.key) ?? s.key, origin: origin(s.key), text: s.text }];
    });
    return {
      path: this.promptFile(),
      template: readFileSync(this.promptFile(), "utf8"),
      rendered,
      sections: out,
      tokens: Math.round(rendered.length / 4),
    };
  }

  /** Replace SYSTEM_PROMPT.md. It must render with the known variables; it applies from the next request. */
  writePrompt(template: string): void {
    if (!template.trim()) throw new Error("The system prompt cannot be empty.");
    renderTemplate(template, promptVars(this.deps), SYSTEM_PROMPT_FILE);
    mkdirSync(dirname(this.promptFile()), { recursive: true });
    writeFileSync(this.promptFile(), template.endsWith("\n") ? template : `${template}\n`);
    this.deps.log.info("agent.prompt_written", { chars: template.length });
    this.deps.bus.changed();
  }

  async close(): Promise<void> {
    await this.events?.stop();
  }
}
