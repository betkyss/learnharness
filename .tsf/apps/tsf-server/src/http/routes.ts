// Route handlers, one per entry in ROUTES (apps/shared/src/routes.ts). Handlers are thin: they validate input and
// call the same factory services the agent's tsf tools call, so the UI, the CLI and the agent stay at parity.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RequestHandler } from "express";
import {
  CONVERSATION_STATUSES,
  ENGINEER,
  TEAM_ROUTES,
  isGrade,
  isThinking,
  type ConversationStatus,
  type TeamRef,
  type TeamSettingsPatch,
  toMarkdown,
  toTranscript,
  type AuthLoginMethod,
  type GateDecision,
  type RouteId,
  type SendBody,
  type SettingsPatch,
  type SubagentSpec,
  type TicketPriority,
  type TicketQuestionAnswer,
  type TicketStatus,
  type TraceSource,
  type TraceStatus,
  type WireEntry,
} from "@tsf/shared";
import { toQuestions } from "../../harness_engineering/classifier/tools/ask-classifier-model.ts";
import { createLearningTicket } from "../learning-friction/ticket.ts";
import type { Factory } from "../factory/factory.ts";
import type { Team } from "../team/team.ts";
import type { ThemeInput } from "../factory/themes.ts";
import { IMAGE_FILE, ImageError, imagesDir, saveUpload } from "../images/index.ts";
import { ApiFault, invalid, notFound } from "./errors.ts";
import type { StreamHub } from "./sse.ts";

type Body = Record<string, unknown>;
const body = (req: { body?: unknown }): Body => (req.body && typeof req.body === "object" ? (req.body as Body) : {});
const str = (b: Body, key: string, max = 100_000): string | undefined => {
  const v = b[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw invalid(`${key} must be a string`);
  if (v.length > max) throw invalid(`${key} is longer than ${max} characters`);
  return v;
};
const int = (v: unknown, key: string): number | undefined => {
  if (v === undefined || v === "") return undefined;
  const count = Number(v);
  if (!Number.isFinite(count)) throw invalid(`${key} must be a number`);
  return count;
};
const param = (p: unknown) => String(p ?? "");
const providerParam = (factory: Factory, p: unknown) => {
  const provider = param(p);
  if (!factory.catalog.providers().some((known) => known.id === provider)) throw invalid(`Unknown provider ${provider}`);
  return provider;
};
/** The fields of a custom theme in a request body; the theme service validates them. */
const themeInput = (b: Body): ThemeInput => ({
  id: str(b, "id", 48),
  name: str(b, "name", 40),
  mode: str(b, "mode", 8) as ThemeInput["mode"],
  colors: b.colors && typeof b.colors === "object" ? (b.colors as ThemeInput["colors"]) : undefined,
  radius: int(b.radius, "radius"),
  font: str(b, "font", 8) as ThemeInput["font"],
});
/** A folder to move into: absent leaves it, null or "" is the top of the list. */
const folderArg = (b: Body, key: string): string | null | undefined => (b[key] === null ? null : str(b, key, 48));

/** One member's routes: every route but the team's, mounted under /m/<id> (and unprefixed for the Lead). */
export type MemberRouteId = Exclude<RouteId, TeamRouteId>;
type TeamRouteId = (typeof TEAM_ROUTES)[number];

export function routes(factory: Factory, hub: StreamHub): Record<MemberRouteId, RequestHandler> {
  const agent = () => factory.agent();
  return {
    health: (_req, res) => res.json({ ok: true, name: factory.settings.get().name, member: factory.member.id, version: factory.config.version }),
    state: (_req, res) => res.json(factory.state()),
    stream: async (req, res) => {
      if (hub.closing) return res.status(503).end();
      await hub.serve(factory, req, res);
    },

    send: async (req, res) => {
      const b = body(req);
      const mode = str(b, "mode");
      if (mode !== undefined && mode !== "followUp" && mode !== "steer") throw invalid('mode must be "followUp" or "steer"');
      const input: SendBody = {
        content: str(b, "content") ?? "",
        mode: mode as SendBody["mode"],
        requestId: str(b, "requestId", 128),
        waitMs: int(b.waitMs, "waitMs"),
        pageId: str(b, "pageId", 64),
        pageTitle: str(b, "pageTitle", 200),
      };
      if (b.images !== undefined) {
        if (!Array.isArray(b.images) || b.images.some((f) => typeof f !== "string" || !IMAGE_FILE.test(f))) throw invalid("images is a list of file names from POST /v1/uploads");
        if (b.images.length > 10) throw invalid("A message takes at most 10 images");
        const missing = (b.images as string[]).find((f) => !existsSync(join(imagesDir(factory.config.paths.dataDir), f)));
        if (missing) throw invalid(`No uploaded image ${missing}. Upload it with POST /v1/uploads first.`);
        if (b.images.length) input.images = b.images as string[];
      }
      if (!input.content.trim() && !input.images) throw invalid("content is empty");
      const result = await agent().send(input);
      res.status(result.status === "done" || result.status === "unanswered" ? 200 : 202).json(result);
    },
    upload: (req, res) => {
      const payload = str(body(req), "data", 12_000_000) ?? "";
      const bytes = Buffer.from(payload.replace(/^data:[^;,]+;base64,/, ""), "base64");
      try {
        const saved = saveUpload(imagesDir(factory.config.paths.dataDir), bytes, "chat");
        res.status(201).json({ ...saved, url: `/images/${saved.file}` });
      } catch (exc) {
        if (exc instanceof ImageError) throw invalid(exc.message);
        throw exc;
      }
    },
    abort: async (_req, res) => {
      await agent().abort();
      res.json({ ok: true });
    },
    compact: async (req, res) => res.status(202).json({ taskId: await agent().compact(str(body(req), "instructions", 4000)) }),
    reset: async (_req, res) => {
      await agent().reset();
      res.json({ ok: true });
    },
    transcript: async (req, res) => {
      const view = await agent().conversation.viewState(factory.durable.ctx);
      let rows: WireEntry[];
      try {
        rows = JSON.parse(JSON.stringify(view.value.entries)) as WireEntry[];
      } finally {
        view.dispose();
      }
      const items = toTranscript(rows);
      if (req.query.format === "markdown") res.type("text/markdown").send(toMarkdown(items));
      else res.json({ items });
    },
    promptGet: async (_req, res) => res.json(await agent().prompt()),
    promptSet: async (req, res) => {
      agent().writePrompt(str(body(req), "template", 200_000) ?? "");
      res.json(await agent().prompt());
    },

    settingsGet: (_req, res) => res.json(factory.settings.get()),
    settingsPatch: async (req, res) => res.json(await factory.patchSettings(body(req) as SettingsPatch)),
    authStatus: async (_req, res) => {
      await factory.auth.refresh();
      res.json(factory.auth.state());
    },
    authLogin: async (req, res) => {
      const provider = providerParam(factory, req.params.provider);
      const method = (str(body(req), "method", 32) ?? "browser") as AuthLoginMethod;
      res.json(await factory.auth.startLogin(provider, method));
    },
    authCode: (req, res) => {
      const provider = providerParam(factory, req.params.provider);
      res.json(factory.auth.submitCode(provider, str(body(req), "code", 4000) ?? ""));
    },
    authCancel: async (req, res) => {
      await factory.auth.cancelLogin(providerParam(factory, req.params.provider));
      res.json({ ok: true });
    },
    authRefresh: async (req, res) => {
      res.json(await factory.auth.refreshModels(providerParam(factory, req.params.provider)));
    },
    authTest: async (req, res) => {
      res.json(await factory.auth.test(providerParam(factory, req.params.provider)));
    },
    authKeySet: async (req, res) => {
      const provider = providerParam(factory, req.params.provider);
      res.json(await factory.auth.setApiKey(provider, str(body(req), "key", 4096) ?? ""));
    },
    authKeyDelete: async (req, res) => {
      res.json(await factory.auth.deleteApiKey(providerParam(factory, req.params.provider)));
    },
    authLogout: async (req, res) => {
      res.json(await factory.auth.logout(providerParam(factory, req.params.provider)));
    },
    toolSet: async (req, res) => {
      const name = param(req.params.name);
      if (!agent().tools().some((t) => t.name === name)) throw notFound(`No tool ${name}`);
      const enabled = body(req).enabled !== false;
      const off = factory.settings.get().agent.disabledTools.filter((t) => t !== name);
      res.json(await factory.patchSettings({ agent: { disabledTools: enabled ? off : [...off, name] } }));
    },
    extensionSet: async (req, res) => {
      const name = param(req.params.name);
      const ext = agent().extensions().find((e) => e.name === name);
      if (!ext) throw notFound(`No extension ${name}`);
      if (ext.locked) throw invalid(`${name} is always on`);
      const enabled = body(req).enabled !== false;
      const off = factory.settings.get().agent.disabledExtensions.filter((e) => e !== name);
      res.json(await factory.patchSettings({ agent: { disabledExtensions: enabled ? off : [...off, name] } }));
    },

    cronList: (_req, res) => res.json(factory.cron.list()),
    cronCreate: (req, res) => {
      const b = body(req);
      const job = factory.cron.create({
        id: str(b, "id", 48),
        name: str(b, "name", 80) ?? "",
        schedule: str(b, "schedule", 120) ?? "",
        prompt: str(b, "prompt", 20_000) ?? "",
        job: str(b, "job", 48) || undefined,
        enabled: b.enabled === undefined ? undefined : b.enabled === true,
      }, b.allowExternal === true);
      res.status(201).json(job);
    },
    cronUpdate: (req, res) => {
      const b = body(req);
      res.json(
        factory.cron.update(param(req.params.id), {
          name: str(b, "name", 80),
          schedule: str(b, "schedule", 120),
          prompt: str(b, "prompt", 20_000),
          job: str(b, "job", 48),
          enabled: b.enabled === undefined ? undefined : b.enabled === true,
        }, b.allowExternal === true),
      );
    },
    cronDelete: (req, res) => {
      factory.cron.delete(param(req.params.id));
      res.json({ ok: true });
    },
    cronRun: async (req, res) => {
      const fired = await factory.cron.run(param(req.params.id));
      const waitMs = Math.min(int(body(req).waitMs, "waitMs") ?? 0, 300_000);
      if (fired.jobRunId) {
        const run = waitMs ? await factory.jobs.wait(fired.jobRunId, waitMs) : factory.jobs.getRun(fired.jobRunId);
        return void res.status(run?.status === "running" ? 202 : 200).json({ ...fired, run });
      }
      if (!waitMs) return void res.status(202).json(fired);
      const result = await agent().settled(fired.submissionId, waitMs);
      res.status(result.status === "done" || result.status === "unanswered" ? 200 : 202).json(result);
    },

    pageList: (_req, res) => res.json(factory.pages.tree()),
    pageGet: (req, res) => {
      const page = factory.pages.get(param(req.params.id));
      if (!page) throw notFound(`No page ${req.params.id}`);
      res.json(page);
    },
    pageCreate: (req, res) => {
      const b = body(req);
      res
        .status(201)
        .json(
          factory.pages.create(
            { id: str(b, "id", 48), title: str(b, "title", 60) ?? "", html: str(b, "html", 400_000) ?? "", folder: str(b, "folder", 48), tag: str(b, "tag", 40), headline: str(b, "headline", 400) },
            "user",
          ),
        );
    },
    pageUpdate: (req, res) => {
      const b = body(req);
      res.json(
        factory.pages.update(
          param(req.params.id),
          { title: str(b, "title", 60), html: str(b, "html", 400_000), folder: folderArg(b, "folder"), position: int(b.position, "position"), tag: str(b, "tag", 40), headline: str(b, "headline", 400) },
          "user",
        ),
      );
    },
    pageDelete: (req, res) => {
      factory.pages.delete(param(req.params.id));
      res.json({ ok: true });
    },
    folderCreate: (req, res) => {
      const b = body(req);
      res.status(201).json(factory.pages.createFolder({ id: str(b, "id", 48), title: str(b, "title", 60) ?? "", parent: str(b, "parent", 48) }, "user"));
    },
    folderUpdate: (req, res) => {
      const b = body(req);
      res.json(
        factory.pages.updateFolder(param(req.params.id), { title: str(b, "title", 60), parent: folderArg(b, "parent"), position: int(b.position, "position") }, "user"),
      );
    },
    folderDelete: (req, res) => res.json(factory.pages.deleteFolder(param(req.params.id))),

    ticketList: (_req, res) => res.json(factory.tickets.list()),
    ticketGet: (req, res) => {
      const ticket = factory.tickets.get(param(req.params.id));
      if (!ticket) throw notFound(`No ticket ${req.params.id}`);
      res.json(ticket);
    },
    ticketCreate: (req, res) => {
      const b = body(req);
      res.status(201).json(
        factory.tickets.create({
          id: str(b, "id", 48),
          title: str(b, "title", 120) ?? "",
          description: str(b, "description", 40_000),
          status: str(b, "status", 32) as TicketStatus | undefined,
          priority: str(b, "priority", 16) as TicketPriority | undefined,
          plan: Array.isArray(b.plan) ? (b.plan as { id?: string; text: string; done?: boolean }[]) : undefined,
        }),
      );
    },
    ticketUpdate: (req, res) => {
      const b = body(req);
      res.json(
        factory.tickets.update(param(req.params.id), {
          title: str(b, "title", 120),
          description: str(b, "description", 40_000),
          status: str(b, "status", 32) as TicketStatus | undefined,
          priority: str(b, "priority", 16) as TicketPriority | undefined,
          position: int(b.position, "position"),
          plan: Array.isArray(b.plan) ? (b.plan as { id?: string; text: string; done?: boolean }[]) : undefined,
        }),
      );
    },
    ticketDelete: (req, res) => {
      factory.tickets.delete(param(req.params.id));
      res.json({ ok: true });
    },
    ticketNote: (req, res) => {
      const b = body(req);
      res.status(201).json(factory.tickets.addNote(param(req.params.id), str(b, "text", 8000) ?? "", "user"));
    },
    ticketProof: (req, res) => {
      const b = body(req);
      const caption = str(b, "caption", 240) ?? "";
      let file = str(b, "file", 128);
      if (!file) {
        const data = str(b, "data", 12_000_000) ?? "";
        if (!data) throw invalid("Provide file or data for a proof screenshot");
        const bytes = Buffer.from(data.replace(/^data:[^;,]+;base64,/, ""), "base64");
        try {
          file = saveUpload(imagesDir(factory.config.paths.dataDir), bytes, "proof").file;
        } catch (error) {
          if (error instanceof ImageError) throw invalid(error.message);
          throw error;
        }
      } else if (!IMAGE_FILE.test(file) || !existsSync(join(imagesDir(factory.config.paths.dataDir), file))) {
        throw invalid(`No uploaded image ${file}. Upload it first.`);
      }
      res.status(201).json(factory.tickets.addProof(param(req.params.id), { file, caption }, "user"));
    },
    ticketProofDelete: (req, res) => {
      res.json(factory.tickets.deleteProof(param(req.params.id), param(req.params.proofId)));
    },
    ticketOptionOrigins: (req, res) => {
      const b = body(req);
      if (!Number.isSafeInteger(b.askedAt)) throw invalid("askedAt must identify the pending request");
      res.json(factory.tickets.setOptionOrigins(param(req.params.id), b.askedAt as number, b.origins));
    },
    ticketAnswer: async (req, res) => {
      const b = body(req);
      const decision = str(b, "decision", 32);
      if (decision !== "approved" && decision !== "needs_work" && decision !== "answered") {
        throw invalid('decision must be "approved", "needs_work", or "answered"');
      }
      const note = str(b, "note", 4000);
      const answers = Array.isArray(b.answers) ? (b.answers as TicketQuestionAnswer[]) : undefined;
      const ticket = factory.tickets.answerGate(param(req.params.id), decision as GateDecision, note, answers);
      const submission = await agent().sendAnswer(ticket, (ticket.gate?.status ?? decision) as GateDecision, note);
      res.json({ ticket, submission });
    },
    ticketCommand: (req, res) => {
      const { decision } = body(req);
      if (decision !== "run" && decision !== "decline") throw invalid("Expected run or decline.");
      factory.commands.answer(param(req.params.id), param(req.params.key), decision);
      res.status(202).json({ ok: true });
    },
    ticketMerge: async (req, res) => {
      res.json(await factory.deploy.mergeAndDeploy(param(req.params.id)));
    },
    ticketLocalDiff: async (req, res) => {
      const diff = await factory.deploy.localDiff(param(req.params.id), param(req.params.key));
      res.set("Cache-Control", "no-store").json({ diff });
    },
    ticketLocalCommit: async (req, res) => {
      const decision = str(body(req), "decision", 16);
      if (decision !== "commit" && decision !== "defer" && decision !== "retry") {
        throw invalid("Expected commit, defer or retry.");
      }
      res.json(await factory.deploy.answerLocalCommit(param(req.params.id), param(req.params.key), decision));
    },

    deployStatus: async (req, res) => {
      if (req.query.probe === "1" || req.query.probe === "true") {
        res.json(await factory.deploy.probe());
        return;
      }
      res.json(factory.deploy.status());
    },
    deployRun: async (req, res) => {
      const b = body(req);
      res.json(await factory.deploy.deployPending({ forceRebuild: b.forceRebuild === true }));
    },

    snippetList: (_req, res) => res.json(factory.snippets.list()),
    snippetCreate: (req, res) => {
      const b = body(req);
      res.status(201).json(
        factory.snippets.create({
          id: str(b, "id", 48),
          title: str(b, "title", 80) ?? "",
          text: str(b, "text", 20_000) ?? "",
          enabled: b.enabled === undefined ? undefined : b.enabled === true,
        }),
      );
    },
    snippetUpdate: (req, res) => {
      const b = body(req);
      res.json(
        factory.snippets.update(param(req.params.id), {
          title: str(b, "title", 80),
          text: str(b, "text", 20_000),
          enabled: b.enabled === undefined ? undefined : b.enabled === true,
        }),
      );
    },
    snippetDelete: (req, res) => {
      factory.snippets.delete(param(req.params.id));
      res.json({ ok: true });
    },

    themeList: (_req, res) => res.json(factory.themes.list()),
    themeCreate: (req, res) => {
      const b = body(req);
      res.status(201).json(factory.themes.create({ ...themeInput(b), base: str(b, "base", 48), apply: b.apply === true }));
    },
    themeUpdate: (req, res) => res.json(factory.themes.update(param(req.params.id), themeInput(body(req)))),
    themeDelete: (req, res) => {
      factory.themes.delete(param(req.params.id));
      res.json({ ok: true });
    },

    traces: (req, res) =>
      res.json(
        factory.traces.page({
          hours: int(req.query.hours, "hours"),
          source: (req.query.source as TraceSource) || undefined,
          status: (req.query.status as TraceStatus) || undefined,
          q: typeof req.query.q === "string" ? req.query.q : undefined,
          limit: int(req.query.limit, "limit"),
          offset: int(req.query.offset, "offset"),
        }),
      ),
    trace: (req, res) => {
      const detail = factory.traces.detail(Number(req.params.id));
      if (!detail) throw notFound(`No run ${req.params.id}`);
      res.json(detail);
    },

    subagentList: (_req, res) => res.json(factory.subagents.list(50)),
    subagentGet: async (req, res) => {
      const info = factory.subagents.get(param(req.params.id));
      if (!info) throw notFound(`No subagent ${req.params.id}`);
      res.json({ ...info, budget: factory.subagents.budgetLine(info), items: await factory.subagents.transcript(info.id) });
    },
    subagentRun: async (req, res) => {
      const b = body(req);
      const model = str(b, "model", 4);
      const thinking = str(b, "thinking", 8);
      if (model !== undefined && !isGrade(model)) throw invalid("model is a grade: S+, S, S-, A+, A, A-, B+, B, B-, C+ or C");
      if (thinking !== undefined && !isThinking(thinking)) throw invalid("thinking must be off, minimal, low, medium, high, xhigh or max");
      const list = (key: string) => (b[key] === undefined ? undefined : Array.isArray(b[key]) && (b[key] as unknown[]).every((x) => typeof x === "string") ? (b[key] as string[]) : (() => { throw invalid(`${key} is a list of names`); })());
      const spec: SubagentSpec = {
        name: str(b, "name", 60) ?? "",
        prompt: str(b, "prompt", 40_000) ?? "",
        systemPrompt: str(b, "systemPrompt", 40_000),
        model: model as SubagentSpec["model"],
        thinking: thinking as SubagentSpec["thinking"],
        extensions: list("extensions"),
        tools: list("tools"),
        maxSpend: int(b.maxSpend, "maxSpend"),
        maxMinutes: int(b.maxMinutes, "maxMinutes"),
        notify: b.notify === undefined ? false : b.notify === true,
      };
      const info = await factory.subagents.run(spec, { kind: "user" }, `user:${str(b, "requestId", 128) ?? crypto.randomUUID()}`);
      const waitMs = Math.min(int(b.waitMs, "waitMs") ?? 0, 3_600_000);
      const done = waitMs ? await factory.subagents.wait(info.id, waitMs) : info;
      res.status(done.status === "running" ? 202 : 200).json(done);
    },
    subagentStop: async (req, res) => res.json(await factory.subagents.stop(param(req.params.id), "engineer")),

    jobList: (_req, res) => res.json(factory.jobs.list()),
    jobRun: async (req, res) => {
      const b = body(req);
      const input = b.input === undefined ? undefined : b.input && typeof b.input === "object" && !Array.isArray(b.input) ? b.input : (() => { throw invalid("input is a JSON object"); })();
      const run = factory.jobs.run(param(req.params.id), { trigger: "user", input, request: str(b, "requestId", 128) ? `user:${str(b, "requestId", 128)}` : undefined });
      const waitMs = Math.min(int(b.waitMs, "waitMs") ?? 0, 3_600_000);
      const done = waitMs ? ((await factory.jobs.wait(run.id, waitMs)) ?? run) : run;
      res.status(done.status === "running" ? 202 : 200).json(done);
    },
    jobRuns: (req, res) => res.json(factory.jobs.runs(Math.min(int(req.query.limit, "limit") ?? 20, 200), typeof req.query.job === "string" ? req.query.job : undefined)),
    jobRunGet: (req, res) => {
      const run = factory.jobs.getRun(Number(req.params.id));
      if (!run) throw notFound(`No job run ${req.params.id}`);
      res.json(run);
    },
    learningDecision: (req, res) => {
      const { runId, approved } = body(req);
      const ticket = typeof approved === "boolean" && typeof runId === "number" &&
        factory.tickets.finishLearning(param(req.params.id), runId, approved);
      if (!ticket) throw invalid("Запрос уже закрыт или не найден.");
      res.json(ticket);
    },
    learningUpgrade: (req, res) => {
      const b = body(req);
      res.json(factory.learning.upgrade(Number(req.params.id), int(b.run, "run") ?? 0, b.preview !== false));
    },
    learningFacts: (req,res) => {
      const e = factory.learning.episode(Number(req.params.id),param(req.params.episode));
      if (!e) throw notFound("Эпизод не найден.");
      const { facts, tutor, learner, ending, helped } = e;
      res.json({ facts, tutor, learner, ending, helped });
    },
    learningGroupArchive: (req, res) => {
      const b = body(req);
      if (typeof b.archived !== "boolean") throw invalid("Укажи действие с группой.");
      res.json(factory.learning.setGroupArchived(Number(req.params.id), int(b.run, "run") ?? 0, str(b, "group", 20) ?? "", b.archived));
    },
    learningBind: (req,res) => {
      const b = body(req);
      res.json(factory.learning.bind(Number(req.params.id), int(b.run,"run") ?? 0, str(b,"group",20) ?? "", str(b,"choice",20) ?? ""));
    },
    learningTicket: (req, res) => {
      const b = body(req);
      res.json(createLearningTicket(factory, Number(req.params.id), int(b.run, "run") ?? 0, str(b, "group", 20) ?? ""));
    },
    learningClear: (req, res) => {
      const { reports } = body(req);
      if (!Array.isArray(reports) || !reports.every(Number.isSafeInteger)) throw invalid("Укажи номера старых отчётов.");
      res.json(factory.learning.clear(reports));
    },
    learningDelete: (req, res) => {
      const id = Number(param(req.params.id));
      const { run } = body(req);
      if (!Number.isSafeInteger(id) || typeof run !== "number" || !Number.isSafeInteger(run)) throw invalid("Укажи номера отчёта и запуска.");
      res.json(factory.learning.removeReport(id, run));
    },
    learningReport: (req, res) => {
      const report = factory.learning.get(param(req.params.id));
      if (!report) throw notFound("Отчёт не найден.");
      res.json(report);
    },
    jobRunStop: async (req, res) => res.json(await factory.jobs.stop(Number(req.params.id))),

    preferenceList: (_req, res) => res.json(factory.preferences.list()),
    preferenceCreate: (req, res) => {
      const b = body(req);
      res.status(201).json(
        factory.preferences.create({
          text: str(b, "text", 1000) ?? "",
          weight: Number(b.weight),
          load: str(b, "load", 8) as "eager" | "lazy" | undefined,
          condition: str(b, "condition", 400),
          source: "user",
        }),
      );
    },
    preferenceUpdate: (req, res) => {
      const b = body(req);
      res.json(
        factory.preferences.update(param(req.params.id), {
          text: str(b, "text", 1000),
          weight: b.weight === undefined ? undefined : Number(b.weight),
          load: str(b, "load", 8) as "eager" | "lazy" | undefined,
          condition: str(b, "condition", 400),
        }),
      );
    },
    preferenceDelete: (req, res) => {
      factory.preferences.delete(param(req.params.id));
      res.json({ ok: true });
    },
    preferenceRate: (req, res) => {
      const b = body(req);
      const pageId = str(b, "pageId", 64) ?? "";
      // A frame can show something other than a page (a report, say): then it names itself.
      const title = factory.pages.get(pageId)?.title ?? str(b, "pageTitle", 200);
      if (!pageId || !title) throw notFound(`No page ${pageId}; a frame that is not a page sends pageTitle`);
      const weight = Number(b.weight);
      if (![-3, -2, -1, 0, 1, 2, 3].includes(weight)) throw invalid("weight is -3 to 3; 0 clears the rating");
      res.json({ preference: factory.preferences.rate({ pageId, pageTitle: title, text: str(b, "text", 1000) ?? "", weight }) ?? null });
    },
    preferenceLoad: (_req, res) => res.json(factory.preferences.load("engineer")),

    classify: async (req, res) => {
      const b = body(req);
      if (!Array.isArray(b.questions) || !b.questions.length || b.questions.length > 8) throw invalid("questions is a list of 1 to 8 { id, type, instructions, options?, levels? }");
      const questions = toQuestions(b.questions as Parameters<typeof toQuestions>[0]);
      if (typeof questions === "string") throw invalid(questions);
      try {
        res.json(await factory.classifier.ask(b.state ?? {}, questions, { caller: str(b, "caller", 40) ?? "api" }));
      } catch (error) {
        throw new ApiFault("unavailable", (error as Error).message);
      }
    },
    toolSummaries: (_req, res) => res.json(factory.summaries.list(agent().conversationId)),
    toolSummaryPrompt: (_req, res) => res.json({ shipped: factory.summaries.shippedPrompt() }),
    toolSummaryTotal: (_req, res) => res.json(factory.summaries.total()),
    componentList: (_req, res) => res.json(factory.components.list()),
    componentSave: (req, res) => {
      const b = body(req);
      res.json(factory.components.save({ name: String(req.params.name), description: str(b, "description", 400) ?? "", html: typeof b.html === "string" ? b.html : "" }, "user"));
    },
    componentDelete: (req, res) => {
      factory.components.delete(String(req.params.name));
      res.status(204).end();
    },

    ui: (req, res) => {
      const command = body(req);
      if (!["focus", "unfocus", "mode", "layout", "toast", "settings", "member"].includes(String(command.action)))
        throw invalid('action must be "focus", "unfocus", "mode", "layout", "toast", "settings" or "member"');
      // Bringing a member to the front is the team's: it reaches every screen, whichever member it shows.
      if (command.action === "member") factory.team.ui({ action: "member", id: str(command, "id", 40) ?? "" });
      else factory.ui(command as never);
      res.json({ ok: true });
    },
  };
}

/** The team's routes: mounted once, never under /m/<id>. The engineer posts in conversations from here. */
export function teamRoutes(team: Team, hub: StreamHub): Record<TeamRouteId, RequestHandler> {
  const list = (v: unknown, key: string): string[] | undefined => {
    if (v === undefined) return undefined;
    if (typeof v === "string") return v.split(",").map((x) => x.trim()).filter(Boolean);
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw invalid(`${key} is a list of member ids`);
    return v as string[];
  };
  const refs = (v: unknown) => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v)) throw invalid("refs is a list of { member, item }");
    return v as TeamRef[];
  };
  return {
    teamGet: (_req, res) => res.json(team.state()),
    teamPatch: (req, res) => {
      team.settings.patch(body(req) as TeamSettingsPatch);
      res.json(team.state());
    },
    teamStream: async (req, res) => {
      if (hub.closing) return res.status(503).end();
      await hub.serveTeam(team, req, res);
    },
    conversationList: (req, res) => {
      const status = typeof req.query.status === "string" && req.query.status ? req.query.status : undefined;
      if (status && !(CONVERSATION_STATUSES as readonly string[]).includes(status)) throw invalid(`status is one of: ${CONVERSATION_STATUSES.join(", ")}`);
      res.json(
        team.service.list({
          status: status as ConversationStatus | undefined,
          q: typeof req.query.q === "string" ? req.query.q : undefined,
          limit: int(req.query.limit, "limit"),
          offset: int(req.query.offset, "offset"),
          archived: req.query.archived === "include" || req.query.archived === "only" ? req.query.archived : "exclude",
        }),
      );
    },
    conversationGet: (req, res) => {
      if (!team.service.get(param(req.params.id))) throw notFound(`No conversation ${req.params.id}`);
      res.json(
        team.service.read(param(req.params.id), {
          after: typeof req.query.after === "string" ? req.query.after : undefined,
          limit: int(req.query.limit, "limit"),
          offset: int(req.query.offset, "offset"),
        }),
      );
    },
    conversationCreate: (req, res) => {
      const b = body(req);
      const sent = team.service.send({
        from: ENGINEER,
        to: list(b.to, "to") ?? [team.settings.get().lead],
        text: str(b, "text", 8000) ?? "",
        title: str(b, "title", 80) ?? "",
        refs: refs(b.refs),
        requestId: `engineer:${str(b, "requestId", 128) ?? crypto.randomUUID()}`,
      });
      res.status(201).json(sent);
    },
    conversationPost: (req, res) => {
      const b = body(req);
      if (!team.service.get(param(req.params.id))) throw notFound(`No conversation ${req.params.id}`);
      const sent = team.service.send({
        from: ENGINEER,
        to: list(b.to, "to"),
        text: str(b, "text", 8000) ?? "",
        conversationId: param(req.params.id),
        refs: refs(b.refs),
        requestId: `engineer:${str(b, "requestId", 128) ?? crypto.randomUUID()}`,
      });
      res.status(201).json(sent);
    },
    conversationDecide: (req, res) => {
      const b = body(req);
      const msg = param(req.params.mid);
      if (!team.service.get(param(req.params.id))) throw notFound(`No conversation ${req.params.id}`);
      const value = Array.isArray(b.value) ? list(b.value, "value") : typeof b.value === "number" ? b.value : str(b, "value", 200);
      if (b.ignored !== undefined && typeof b.ignored !== "boolean") throw invalid("ignored is true or false");
      res.json(team.service.decide(msg, { value, other: str(b, "other", 2000), ignored: b.ignored === true }));
    },
    decisionList: (_req, res) => res.json(team.service.openDecisions()),
    conversationPromptGet: (_req, res) => res.json(team.handle.conversationPrompt()),
    conversationPromptSet: (req, res) => res.json(team.handle.setConversationPrompt(str(body(req), "template", 40_000) ?? "")),
    conversationUpdate: (req, res) => {
      const b = body(req);
      const status = str(b, "status", 12);
      if (status !== undefined && !(CONVERSATION_STATUSES as readonly string[]).includes(status)) throw invalid(`status is one of: ${CONVERSATION_STATUSES.join(", ")}`);
      if (b.archived !== undefined && typeof b.archived !== "boolean") throw invalid("archived is true or false");
      const id = param(req.params.id);
      if (b.title !== undefined || status !== undefined || b.summary !== undefined)
        team.service.update(id, { title: str(b, "title", 80), status: status as ConversationStatus | undefined, summary: str(b, "summary", 400) }, ENGINEER);
      if (b.archived !== undefined) team.service.archive(id, b.archived as boolean, ENGINEER);
      res.json(team.service.get(id));
    },
  };
}
