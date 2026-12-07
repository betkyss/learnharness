// Route handlers, one per entry in ROUTES (apps/shared/src/routes.ts). Handlers are thin: they validate input and
// call the same factory services the agent's tsf tools call, so the UI, the CLI and the agent stay at parity.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RequestHandler } from "express";
import {
  isModelProvider,
  toMarkdown,
  toTranscript,
  type AuthLoginMethod,
  type GateDecision,
  type RouteId,
  type SendBody,
  type SettingsPatch,
  type TicketPriority,
  type TicketStatus,
  type TraceSource,
  type TraceStatus,
  type WireEntry,
} from "@tsf/shared";
import type { Factory } from "../factory/factory.ts";
import type { ThemeInput } from "../factory/themes.ts";
import { IMAGE_FILE, ImageError, imagesDir, saveUpload } from "../images/index.ts";
import { invalid, notFound } from "./errors.ts";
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
  const n = Number(v);
  if (!Number.isFinite(n)) throw invalid(`${key} must be a number`);
  return n;
};
const param = (p: unknown) => String(p ?? "");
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

export function routes(factory: Factory, hub: StreamHub): Record<RouteId, RequestHandler> {
  const agent = () => factory.agent();
  return {
    health: (_req, res) => res.json({ ok: true, name: factory.settings.get().name, version: factory.config.version }),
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
      const data = str(body(req), "data", 12_000_000) ?? "";
      const bytes = Buffer.from(data.replace(/^data:[^;,]+;base64,/, ""), "base64");
      try {
        const saved = saveUpload(imagesDir(factory.config.paths.dataDir), bytes, "chat");
        res.status(201).json({ ...saved, url: `/images/${saved.file}` });
      } catch (error) {
        if (error instanceof ImageError) throw invalid(error.message);
        throw error;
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
      let entries: WireEntry[];
      try {
        entries = JSON.parse(JSON.stringify(view.value.entries)) as WireEntry[];
      } finally {
        view.dispose();
      }
      const items = toTranscript(entries);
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
      const provider = param(req.params.provider);
      if (!isModelProvider(provider)) throw invalid(`Unknown provider ${provider}`);
      const method = (str(body(req), "method", 32) ?? "browser") as AuthLoginMethod;
      res.json(await factory.auth.startLogin(provider, method));
    },
    authCode: (req, res) => {
      const provider = param(req.params.provider);
      if (!isModelProvider(provider)) throw invalid(`Unknown provider ${provider}`);
      res.json(factory.auth.submitCode(provider, str(body(req), "code", 4000) ?? ""));
    },
    authCancel: async (req, res) => {
      const provider = param(req.params.provider);
      if (!isModelProvider(provider)) throw invalid(`Unknown provider ${provider}`);
      await factory.auth.cancelLogin(provider);
      res.json({ ok: true });
    },
    authRefresh: async (req, res) => {
      const provider = param(req.params.provider);
      if (!isModelProvider(provider)) throw invalid(`Unknown provider ${provider}`);
      res.json(await factory.auth.refreshModels(provider));
    },
    authLogout: async (req, res) => {
      const provider = param(req.params.provider);
      if (!isModelProvider(provider)) throw invalid(`Unknown provider ${provider}`);
      res.json(await factory.auth.logout(provider));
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
        enabled: b.enabled === undefined ? undefined : b.enabled === true,
      });
      res.status(201).json(job);
    },
    cronUpdate: (req, res) => {
      const b = body(req);
      res.json(
        factory.cron.update(param(req.params.id), {
          name: str(b, "name", 80),
          schedule: str(b, "schedule", 120),
          prompt: str(b, "prompt", 20_000),
          enabled: b.enabled === undefined ? undefined : b.enabled === true,
        }),
      );
    },
    cronDelete: (req, res) => {
      factory.cron.delete(param(req.params.id));
      res.json({ ok: true });
    },
    cronRun: async (req, res) => {
      const fired = await factory.cron.run(param(req.params.id));
      const waitMs = Math.min(int(body(req).waitMs, "waitMs") ?? 0, 300_000);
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
        .json(factory.pages.create({ id: str(b, "id", 48), title: str(b, "title", 60) ?? "", html: str(b, "html", 400_000) ?? "", folder: str(b, "folder", 48) }, "user"));
    },
    pageUpdate: (req, res) => {
      const b = body(req);
      res.json(
        factory.pages.update(
          param(req.params.id),
          { title: str(b, "title", 60), html: str(b, "html", 400_000), folder: folderArg(b, "folder"), position: int(b.position, "position") },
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
    ticketAnswer: async (req, res) => {
      const b = body(req);
      const decision = str(b, "decision", 32);
      if (decision !== "approved" && decision !== "needs_work") {
        throw invalid('decision must be "approved" or "needs_work"');
      }
      const note = str(b, "note", 4000);
      const ticket = factory.tickets.answerGate(param(req.params.id), decision as GateDecision, note);
      const submission = await agent().sendAnswer(ticket, decision as GateDecision, note);
      res.json({ ticket, submission });
    },
    ticketMerge: async (req, res) => {
      res.json(await factory.deploy.mergeAndDeploy(param(req.params.id)));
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

    ui: (req, res) => {
      const command = body(req);
      if (!["focus", "unfocus", "mode", "layout", "toast", "settings"].includes(String(command.action)))
        throw invalid('action must be "focus", "unfocus", "mode", "layout", "toast" or "settings"');
      factory.ui(command as never);
      res.json({ ok: true });
    },
  };
}
