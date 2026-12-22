// openTeam: the whole small agent team in one process. The team settings, team.sqlite and the team service, then one
// openFactory per member in team order (the Lead first), each with its own data dir, settings, mission, jobs and
// durable agent. Team messages are in-process calls into each member's durable conversation. close() shuts the
// members down in reverse.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { memberPaths } from "@tsf/shared/node";
import { memberTheme, themeById, toTranscript, type MemberCard, type TeamFrame, type TeamState, type WireEntry } from "@tsf/shared";
import type { Config } from "../config.ts";
import { openDb } from "../factory/db.ts";
import { LEARNING_JOB } from "@tsf/shared";
import { openFactory, type FactoryOptions, type Factory } from "../factory/factory.ts";
import type { Logger } from "../log.ts";
import { openTeamDb } from "./db.ts";
import type { MemberContext, MemberView, TeamHandle } from "./handle.ts";
import { TeamService } from "./service.ts";
import { memberDefaults, TeamError, TeamSettingsStore } from "./settings.ts";
import { conversationPromptFile, readConversationPrompt, writeConversationPrompt } from "./prompt.ts";
import { promptVars } from "../factory/agent.ts";

export interface Team {
  config: Config;
  log: Logger;
  settings: TeamSettingsStore;
  service: TeamService;
  handle: TeamHandle;
  /** Every member, in switcher order. */
  members(): Factory[];
  member(id: string): Factory | undefined;
  lead(): Factory;
  state(): TeamState;
  /** Team frames: conversations and ui commands. */
  onFrame(fn: (frame: TeamFrame) => void): () => void;
  /** Something any card shows changed: a member's state, a conversation, a status line, the team settings. */
  onChange(fn: () => void): () => void;
  activate(): void;
  close(): Promise<void>;
}

/** A member's log lines carry its id. */
function memberLog(log: Logger, member: string): Logger {
  return {
    debug: (event, fields = {}) => log.debug(event, { member, ...fields }),
    info: (event, fields = {}) => log.info(event, { member, ...fields }),
    warn: (event, fields = {}) => log.warn(event, { member, ...fields }),
    error: (event, fields = {}) => log.error(event, { member, ...fields }),
  };
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

export async function openTeam(config: Config, log: Logger, options: { defer?: boolean; services?: Pick<FactoryOptions, "deployMonitor" | "deployExecutor" | "telegramMonitor" | "telegramApi" | "telegramToken">; cron?: boolean; jobsDir?: (id: string) => string | undefined } = {}): Promise<Team> {
  mkdirSync(config.paths.dataDir, { recursive: true, mode: 0o700 });
  const settings = new TeamSettingsStore(config.paths.settingsFile, log);
  const roster = settings.get();
  const file = join(config.paths.dataDir, "learnharness.sqlite");
  const learn = existsSync(file) || roster.members.some(m => m.id === "developer" || m.id === "analyst");
  if (learn) {
    const expected = ["lead", "developer", "analyst"];
    if (roster.lead !== "lead" || roster.members.map(m => m.id).join() !== expected.join() ||
        roster.members.map(m => m.list).join() !== "conversations,kanban,pages" || settings.warnings.length)
      throw new TeamError("Invalid LearnHarness roster or team settings.");
    for (const m of roster.members) {
      if (m.id !== "developer" && m.extensions.some(e => !["factory", "team", "preferences", "classifier", "jobs", "tool-summary", "identity"].includes(e)))
        throw new TeamError(`Unsafe extension for ${m.id}`);
    }
  }
  const domain = learn ? openDb(file) : undefined;
  const db = openTeamDb(join(config.paths.dataDir, "team.sqlite"));
  const service = new TeamService(db, settings, log);
  const opened = new Map<string, Factory>();
  const uiFrames = new Set<(frame: TeamFrame) => void>();

  const get = (id: string): Factory => {
    const f = opened.get(id);
    if (!f) throw new TeamError(`No member "${id}". Members: ${settings.get().members.map((m) => m.id).join(", ")}.`);
    return f;
  };
  const order = (): Factory[] => settings.get().members.flatMap((m) => (opened.has(m.id) ? [opened.get(m.id)!] : []));

  function card(f: Factory): MemberCard {
    const s = f.settings.get();
    const entry = f.member.entry();
    const info = f.agent().info();
    const theme = memberTheme(themeById(s.theme, s.customThemes), entry.theme);
    const line = service.statusOf(f.member.id);
    const latest = f.traces.latest(f.agent().conversationId);
    const preview = f.list.preview(settings.get().switcher.previewItems);
    return {
      id: f.member.id,
      role: entry.role,
      lead: f.member.lead,
      name: s.name,
      agentName: s.agentName,
      description: entry.description,
      list: entry.list,
      agent: { status: info.status, ...(info.activity ? { activity: info.activity } : {}), queued: info.queued },
      ...(line ? { line } : {}),
      view: { label: f.list.label(), total: f.list.total(), counts: f.list.counts(), preview },
      spendToday: f.traces.spend().today,
      tier: s.agent.model,
      cronOn: f.cron.list().filter((c) => c.enabled && !c.error).length,
      theme: { accent: theme.vars.accent, tint: entry.theme.tint, vars: theme.vars, mode: theme.mode },
      activityAt: Math.max(preview[0]?.updatedAt ?? 0, latest?.endedAt ?? 0, latest?.startedAt ?? 0, line?.at ?? 0),
    };
  }

  function view(f: Factory): MemberView {
    return {
      id: f.member.id,
      entry: f.member.entry(),
      lead: f.member.lead,
      card: () => card(f),
      state: () => f.state(),
      settings: () => f.settings.get(),
      list: f.list,
      cron: () => f.cron.list(),
      jobRuns: (limit = 10) => f.jobs.runs(limit),
      traces: (limit = 10) => ({ spend: f.traces.spend(), runs: f.traces.page({ limit }).runs }),
      transcript: async (limit = 20) => {
        const v = await f.agent().conversation.viewState(f.durable.ctx);
        try {
          return toTranscript(JSON.parse(JSON.stringify(v.value.entries)) as WireEntry[]).slice(-limit);
        } finally {
          v.dispose();
        }
      },
    };
  }

  const handle: TeamHandle = {
    settings: () => settings.get(),
    warnings: () => [...settings.warnings],
    get lead() {
      return settings.get().lead;
    },
    service,
    cards: () => order().map(card),
    member: (id) => view(get(id)),
    patchTeam: (patch) => settings.patch(patch),
    patchSettings: (id, patch) => get(id).settings.patch(patch),
    updateCron: (id, cronId, change) => get(id).cron.update(cronId, change),
    abort: (id) => get(id).agent().abort(),
    noticeTo: (id, text, requestId) => {
      const team = settings.get();
      const role = team.members.find((m) => m.id === id)?.role ?? id;
      let conversation = service
        .list({ limit: 200 })
        .find((c) => c.status !== "done" && c.title === `Settings for ${role}` && sameSet(c.participants, [team.lead, id]));
      if (conversation && conversation.messageCount >= team.communication.maxMessagesPerConversation) {
        service.close(conversation.id, "Settings notices, continued in a new conversation.", team.lead);
        conversation = undefined;
      }
      return service.send({
        from: team.lead,
        to: [id],
        text,
        conversationId: conversation?.id,
        title: conversation ? undefined : `Settings for ${role}`,
        requestId: `${requestId}:notice`,
        force: true,
      });
    },
    conversationPrompt: () => {
      const path = conversationPromptFile(config.promptsDir);
      return { path, template: readConversationPrompt(path) };
    },
    setConversationPrompt: (template) => {
      const path = conversationPromptFile(config.promptsDir);
      writeConversationPrompt(path, template, promptVars(get(settings.get().lead)));
      log.info("team.conversation_prompt_written", { chars: template.length });
      for (const f of opened.values()) f.bus.changed();
      return { path, template: readConversationPrompt(path) };
    },
    ui: (command) => {
      get(command.id);
      for (const fn of uiFrames) fn({ type: "ui", command });
    },
  };

  const boot = settings.get();
  const ids = [boot.lead, ...boot.members.map((m) => m.id).filter((id) => id !== boot.lead)];
  try {
    for (const id of ids) {
      const first = boot.members.find((m) => m.id === id)!;
      const member: MemberContext = {
        id,
        entry: () => settings.member(id) ?? first,
        lead: id === boot.lead,
        paths: memberPaths(config.paths, config.appDir, id, config.missionsDir),
        look: settings.lookFor(id),
        defaults: memberDefaults(first, id === boot.lead),
      };
      opened.set(id, await openFactory(config, memberLog(log, id), { member, team: handle, ...options.services,
        domain: id === boot.lead ? undefined : domain, owner: domain && id === "analyst" ? get("developer") : undefined, cron: options.cron, jobsDir: options.jobsDir?.(id) }));
    }
  } catch (error) {
    for (const f of [...opened.values()].reverse()) await f.close().catch(() => {});
    settings.close();
    domain?.close();
    db.close();
    throw error;
  }

  service.setAnswering((member) => opened.get(member)?.agent().answering());
  service.setNames(() => Object.fromEntries([...opened.values()].map((f) => [f.member.id, f.settings.get().agentName])));
  service.setDeliver(async (delivery) => {
    await get(delivery.recipient).agent().sendTeam(delivery);
  });
  let activated = false;
  function activate() {
    if (activated || config.mode === "verify" || config.mode === "connect") return;
    activated = true;
    for (const f of opened.values()) f.activate();
    if (domain && config.mode === "active") {
      const pending = domain.prepare("SELECT id, job_id FROM job_runs WHERE status = 'running' ORDER BY id").all();
      for (const row of pending) get(row.job_id === LEARNING_JOB ? "analyst" : "developer").jobs.resumeOne(Number(row.id));
    }
    service.resume();
  }
  // Ticket decisions and deploy state are shared. Do not send either agent's transcript to its peer.
  const unwatch = domain ? get("developer").bus.onChange(() => get("analyst").bus.changed()) : undefined;

  // The catch-up job never piles up: a tick waits while the Lead works or while the last run is still going (D5b).
  const lead = get(boot.lead);
  if (lead.member.entry().list === "conversations") lead.cron.setGate((job) => {
    if (config.cronEnabled && !config.cronEnabled.includes(lead.member.id + "/" + job.id)) return "Schedule paused for migration";
    if (job.job !== "team-catch-up") return undefined;
    if (lead.agent().info().status !== "idle") return "The Lead is busy";
    if (lead.jobs.runs(5, "team-catch-up").some((r) => r.status === "running")) return "The last catch-up is still running";
    return undefined;
  });

  // The team settings changed (names, roles, the look): every member's state and every card.
  const stopSettings = settings.subscribe(() => {
    for (const f of opened.values()) f.bus.changed();
    service.changed();
  });
  if (config.mode !== "verify") settings.watch();
  if (!options.defer) activate();
  log.info("team.opened", { name: boot.name, members: ids, lead: boot.lead });

  return {
    config,
    log,
    settings,
    service,
    handle,
    members: order,
    member: (id) => opened.get(id),
    lead: () => get(settings.get().lead),
    state: () => {
      const team = settings.get();
      return { name: team.name, lead: team.lead, settings: team, members: order().map(card), openConversations: service.openCount(), archivedConversations: service.archivedCount(), warnings: [...settings.warnings] };
    },
    onFrame: (fn) => {
      uiFrames.add(fn);
      const stop = service.onFrame(fn);
      return () => {
        uiFrames.delete(fn);
        stop();
      };
    },
    onChange: (fn) => {
      const stops = [service.onChange(fn), ...[...opened.values()].map((f) => f.bus.onChange(fn))];
      return () => stops.forEach((s) => s());
    },
    activate,
    async close() {
      unwatch?.();
      stopSettings();
      settings.close();
      service.shutdown();
      for (const f of [...opened.values()].reverse()) await f.close();
      domain?.close();
      db.close();
      log.info("team.closed", {});
    },
  };
}
