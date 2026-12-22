#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// tsf: operate a Tiny Software Factory from a terminal, a script or an in-loop agent. Every command calls the same
// bearer-token API the browser uses. `just tsf cli <command>` runs it; `tsf help` lists the commands.
//
//   TSF_URL (default http://127.0.0.1:$TSF_PORT, port 4900)   TSF_TOKEN (default .tsf/apps/tsf-server/.data/token)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import {
  AgentModel,
  COMMAND_OUTCOMES,
  TsfClient,
  TsfError,
  ago,
  clip,
  duration,
  formatGateAnswers,
  formatGateQuestions,
  modelLabel,
  newRequestId,
  qualifiedModelId,
  tierLabel,
  tokens,
  until,
  usd,
  type AuthLoginState,
  type AuthState,
  type CronJob,
  type CronStatus,
  type DeployTargetStatus,
  type JobInfo,
  type JobRunInfo,
  type KanbanSettings,
  type ModelProvider,
  type ProviderTestResult,
  type PageComponent,
  type Preference,
  type SubagentInfo,
  weightLabel,
  type FactoryState,
  type PromptInfo,
  type SendResult,
  type UploadResult,
  type Settings,
  type SettingsPatch,
  type CustomTheme,
  type Snippet,
  type Ticket,
  type TicketMeta,
  type TicketPriority,
  type TicketStatus,
  type TraceDetail,
  type TracesPage,
  type Folder,
  type Page,
  type PageMeta,
  type PageTree,
  type TranscriptItem,
} from "@tsf/shared";
import { loadEnv, port, readToken, tsfPaths } from "@tsf/shared/node";
import { decisionAnswerText, memberBase, senderRole, singular, type Conversation, type ConversationDetail, type MemberCard, type TeamMessage, type TeamState } from "@tsf/shared";

const HELP = `tsf: operate this Tiny Software Factory, a small agent team

  -m, --member <id>                      every command below reaches this member (default: the Lead)

  team                                   the roster: each member's role, status, list and spend
  team send <to,to|all> "<text>" --title "<title>" | team send [<to>] "<text>" --conversation C-n
                                         post as the engineer: a new conversation, or into one. @Member-1 or
                                         @all in the text reaches who it mentions; with neither, everyone in it
  team prompt | team prompt set --file CONVERSATION_PROMPT.md
                                         the conversation prompt every member reads
  team name ["<your name>"]              your name on the team: how the UI and the agents refer to you ("" clears it)
  team colors [<primary> <secondary>]    your two colors when you are @mentioned or a decision waits on you (hex)
  conversations [--status open|waiting|done] [--archived | --all] | conversations <C-n> [--limit 20]
  conversations close <C-n> --summary "<one line>" | conversations rename <C-n> --title "<title>"
  conversations wait <C-n> | conversations reopen <C-n> | conversations archive <C-n> | conversations unarchive <C-n>
  decisions                              the decisions waiting on you: the cards the Lead asked with team_ask
  decide <M-n> <answer> [--other "<text>"]  answer one: yes or no, an option (its text or number), options a,b, or an amount
  decide <M-n> --ignore                  close it unanswered: whoever asked hears it only when it was waiting on you
  ui member <id>                         bring a member to the front on every open screen

  status                                 without -m, one block per member, the Lead first
  health [--wait 30]                     exit 0 once the factory answers
  send "<message>" [--wait 120] [--steer] [--page <id>] [--image a.png,b.png]
                                         message the agent; --wait prints the answer
  watch                                  follow the agent live until Ctrl+C
  transcript                             the active conversation as markdown
  abort | compact | reset                stop the run, compact the context, start a new context
  open [--print]                         open the factory in a browser, signed in
  token                                  print the bearer token (for people, never paste it in chat)

  cron list                              cron prompts and cron jobs, apart
  cron add --name <n> --schedule "<cron>" (--prompt "<text>" | --job <job id>) [--id <id>] [--off]
  cron update <id> [--name] [--schedule] [--prompt | --job <job id>] [--on|--off]
  cron run <id> [--wait 120] | cron rm <id>

  tickets                                list Kanban tickets
  tickets show <id> | tickets rm <id>
  reports archive-group <report> <run> <group> | reports restore-group <report> <run> <group>
  tickets from-report <report> <run> <group>  queue a saved problem or return its ticket
  tickets add --title <t> [--file spec.md | --description "<md>"] [--status queue] [--priority normal]
  tickets update <id> [--title <t>] [--status <s>] [--priority <p>] [--file spec.md | --description "<md>"]
  tickets move <id> <status> | tickets note <id> "<text>"
  tickets approve <id> [--note "<text>"] | tickets reject <id> --note "<text>"
  tickets merge <id>                     merge & deploy an already-approved ticket

  deploy [status [--probe] | run [--rebuild]]
                                         MacBook deploy status or deploy pending tickets

  components [list] | components show <name> | components rm <name>
                                         the page-kit parts the agent reuses

  jobs                                   every job file, with its newest runs
  jobs run <job id> [--input '{"k":1}'] [--wait 300]
  jobs runs [--job <id>] | jobs show <run id> | jobs stop <run id>

  subagents                              the newest subagents with status and spend
  subagents run --name <n> --prompt "<task>" [--system "<specialization>"] [--model C+]
                [--extensions coding-tools,classifier] [--tools read,bash] [--max-spend 0.1] [--minutes 5] [--wait 300]
  subagents show <id> | subagents stop <id>

  prefs                                  user preferences, with what is in the agent's context
  prefs add --text "<what>" --weight 2 [--lazy --when "<condition>"]
  prefs update <id> [--text] [--weight] | prefs rm <id> | prefs load
  prefs rate <page id> "<what it is>" <-3 to 3>   a page's thumbs: 0 clears

  classify --state '<json or text>' --question "id:noul:Is it an incident?" [--question "sev:choice:How bad?:low=fine,high=bad"]

  pages                                  the list: folders and pages as a tree
  pages show <id> | pages rm <id>
  pages add --title <t> (--html "<html>" | --file page.html) [--folder <id>]
  pages update <id> [--html "<html>" | --file page.html] [--title <t>] [--folder <id> | --top]
  folders add --title <t> [--parent <id>]
  folders update <id> [--title <t>] [--parent <id> | --top] | folders rm <id>

  snippets | snippets show <id> | snippets rm <id>
  snippets add --title <t> (--text "<markdown>" | --file s.md) [--off]
  snippets update <id> [--title <t>] [--text "<markdown>" | --file s.md] [--on|--off]

  themes | themes show <id> | themes rm <id>
  themes add --name <n> [--base <theme>] [--file colors.json] [--apply]
  themes update <id> --file theme.json   (a json of name, mode, colors, radius, font)

  settings                               print settings.json as the server sees it
  settings set key=value ...             theme=midnight model=S thinking=medium workspace=tsf
                                         when-busy=steer tiers=off thinking-display=entry name="My factory"
                                         hotkey.cron=shift+c (empty puts the default back)
                                         animations.caret=off animations.bar-pulse=sweep
                                         agent-name=Forge subagents.model=C+ subagents.max-spend=0.5
                                         subagents.max-minutes=10 subagents.max-running=4
                                         tool-summary.every=3 tool-summary.model=C+ tool-summary.lines=2
                                         tool-summary.custom=off (keeps the custom prompt, runs the default)
                                         member-theme.accent=slot-3 member-theme.tint=0.06 (this member's look)
                                         (theme, hotkeys, animations and brand are the team's: every member)
                                         (animations: sliding, caret, press, tool-pop, unread, count-up)
  auth | auth status                     connected model providers, with a relay's probe state and reason
  auth login [openai-codex|antigravity] [--device]
                                         sign in to OpenAI Codex or Google Antigravity (pi-antigravity)
  auth refresh [antigravity|<relay id>]  refresh a dynamic model catalog (Antigravity or a settings.json provider)
  auth test <provider>                   one tiny chat through a provider with its real API key
  auth logout [openai-codex|antigravity] sign out of an OAuth provider
  tools | tools on <name> | tools off <name>
  extensions | extensions on <name> | extensions off <name>
  prompt | prompt --rendered | prompt set --file SYSTEM_PROMPT.md
  traces [--hours 24] [--source chat|cron|page|subagent|job|team] [--q text] | traces <run id>
  ui toast "<text>" | ui focus <page or folder id> | ui unfocus | ui layout list,page,agent

  --json prints the raw API response. TSF_URL and TSF_TOKEN reach a remote factory.`;

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  strict: false,
  options: {
    json: { type: "boolean" },
    wait: { type: "string" },
    steer: { type: "boolean" },
    page: { type: "string" },
    image: { type: "string" },
    folder: { type: "string" },
    parent: { type: "string" },
    top: { type: "boolean" },
    print: { type: "boolean" },
    name: { type: "string" },
    id: { type: "string" },
    schedule: { type: "string" },
    prompt: { type: "string" },
    on: { type: "boolean" },
    off: { type: "boolean" },
    title: { type: "string" },
    html: { type: "string" },
    text: { type: "string" },
    base: { type: "string" },
    apply: { type: "boolean" },
    file: { type: "string" },
    rendered: { type: "boolean" },
    hours: { type: "string" },
    source: { type: "string" },
    q: { type: "string" },
    job: { type: "string" },
    input: { type: "string" },
    system: { type: "string" },
    model: { type: "string" },
    extensions: { type: "string" },
    tools: { type: "string" },
    "max-spend": { type: "string" },
    minutes: { type: "string" },
    weight: { type: "string" },
    lazy: { type: "boolean" },
    when: { type: "string" },
    state: { type: "string" },
    question: { type: "string", multiple: true },
    member: { type: "string", short: "m" },
    conversation: { type: "string" },
    summary: { type: "string" },
    status: { type: "string" },
    limit: { type: "string" },
    archived: { type: "boolean" },
    all: { type: "boolean" },
    other: { type: "string" },
    ignore: { type: "boolean" },
    device: { type: "boolean" },
    priority: { type: "string" },
    description: { type: "string" },
    note: { type: "string" },
    probe: { type: "boolean" },
    rebuild: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

const paths = tsfPaths();
if (process.env.TSF_ENV_FILE !== "none") loadEnv(paths);
const baseUrl = (process.env.TSF_URL || `http://127.0.0.1:${port()}`).replace(/\/+$/, "");
const token = readToken(paths.dataDir);
/** -m reaches one member's routes (/m/<id>); without it, the Lead's. The team's routes are always unprefixed. */
const member = typeof flags.member === "string" && flags.member ? flags.member : undefined;
const memberUrl = member ? baseUrl + memberBase(member) : baseUrl;
const api = new TsfClient(memberUrl, token);
const team = new TsfClient(baseUrl, token);

const out = (value: unknown, text: () => string) => console.log(flags.json ? JSON.stringify(value, null, 2) : text());
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

function stateLine(s: FactoryState, card?: MemberCard): string {
  const a = s.agent;
  const rawModel = qualifiedModelId(a.model.model, a.model.provider);
  const model = s.settings.models.showAsTiers ? tierLabel(a.model.grade) : rawModel;
  const status = a.status === "idle" ? "idle" : `${a.status}${a.activity ? `: ${a.activity}` : ""}`;
  const lines = [
    `${s.name}${s.settings.agentName ? ` (${s.settings.agentName})` : ""}  ${status}${a.queued ? `, ${a.queued} queued` : ""}`,
    `model      ${model}, thinking ${a.thinking}, context ${tokens(a.context.tokens)} of ${tokens(a.context.window)}`,
    `workspace  ${a.cwd}`,
    `spend      ${usd(s.spend.today)} today, ${usd(s.spend.total)} all time`,
    ...(s.member.list === "kanban" ? [
    `tickets    ${s.tickets.length ? s.tickets.map((t) => `${t.id} [${t.status}]`).join(", ") : "none"}`,
    `macbook    ${s.deployTarget.host} (${s.deployTarget.reachable ? "online" : "offline"}, ${s.deployTarget.pendingCount} pending${s.deployTarget.lastDeployedCommit ? `, deployed ${s.deployTarget.lastDeployedCommit.slice(0, 7)}` : ""})`,
    ] : []),
    s.member.list === "pages"
      ? `${s.settings.pages.label.toLowerCase().padEnd(10)} ${s.pages.map((p) => p.id).join(", ") || "none"}${s.folders.length ? ` in ${s.folders.length} ${s.folders.length === 1 ? "folder" : "folders"}` : ""}`
      : `list       ${card?.view.label ?? s.member.list}: ${card ? Object.entries(card.view.counts).map(([k, n]) => `${n} ${n === 1 ? singular(k) : k}`).join(", ") || "none" : "see tsf team"}`,
    ...(card?.line ? [`team       ${card.line.state}: ${card.line.text}${card.line.conversationId ? ` (${card.line.conversationId})` : ""}`] : []),
    `cron       ${s.cron.map((j) => `${j.id}${j.kind === "job" ? " [job]" : ""} (${j.enabled ? `next ${until(j.nextRun)}` : "off"})`).join(", ") || "none"}`,
    `jobs       ${s.jobs.map((j) => j.id).join(", ") || "none"}${s.jobRuns.some((r) => r.status === "running") ? `, ${s.jobRuns.filter((r) => r.status === "running").length} running` : ""}`,
    `subagents  ${s.subagents.filter((x) => x.status === "running").length} running, ${s.subagents.length} recent`,
    `prefs      ${s.preferences.length}, ${s.preferencesLoaded.ids.length} in context`,
    `classifier ${s.classifier.backend}`,
    `tools      ${s.tools.filter((t) => t.enabled).length} on, ${s.tools.filter((t) => !t.enabled).length} off`,
  ];
  for (const w of s.warnings) lines.push(`warning    ${w}`);
  return lines.join("\n");
}

function printItem(item: TranscriptItem) {
  if (item.kind === "user") console.log(`\n> ${item.source ? `[${item.source.type} ${item.source.label}] ` : ""}${item.text}`);
  else if (item.kind === "assistant")
    for (const b of item.blocks) {
      if (b.type === "text") console.log(`\n${b.text}`);
      else if (b.type === "tool") console.log(`  ${b.call.status === "error" ? "x" : "+"} ${b.call.name} ${clip(JSON.stringify(b.call.args ?? {}), 120)}`);
    }
  else if (item.kind === "event") console.log(`\n-- ${item.text}`);
}

async function watch() {
  const model = new AgentModel();
  const printed = new Set<string>();
  const ctrl = new AbortController();
  process.on("SIGINT", () => ctrl.abort());
  console.log(`Watching ${baseUrl}. Ctrl+C stops watching; the agent keeps working.`);
  try {
    for await (const frame of api.stream(ctrl.signal)) {
      if (frame.type === "ui" && frame.command.action === "toast") console.log(`\n[toast] ${frame.command.text}`);
      if (!model.apply(frame)) continue;
      for (const item of model.state.items) {
        if (item.kind === "tool" || (item.kind === "assistant" && item.streaming)) continue;
        const k = `${item.kind}:${item.id}`;
        if (printed.has(k)) continue;
        printed.add(k);
        if (frame.type === "agent.snapshot") continue;
        printItem(item);
      }
    }
  } catch (err) {
    if (!ctrl.signal.aborted) throw err;
  }
}

function settingsPatch(pairs: string[]): SettingsPatch {
  const patch: SettingsPatch = { agent: {} };
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    if (at < 1) fail(`Expected key=value, got "${pair}"`);
    const key = pair.slice(0, at);
    const v = pair.slice(at + 1);
    if (key === "theme") patch.theme = v;
    else if (key === "name") patch.name = v;
    else if (key === "workspace") patch.workspace = v as Settings["workspace"];
    else if (key === "model") patch.agent!.model = v as Settings["agent"]["model"];
    else if (key === "thinking") patch.agent!.thinking = v as Settings["agent"]["thinking"];
    else if (key === "when-busy") patch.agent!.whenBusy = v as Settings["agent"]["whenBusy"];
    else if (key === "show-cron-runs") patch.showCronRuns = v !== "off" && v !== "false";
    else if (key === "tiers") patch.models = { ...patch.models, showAsTiers: v !== "off" && v !== "false" };
    else if (key === "thinking-display") patch.models = { ...patch.models, thinkingDisplay: v as Settings["models"]["thinkingDisplay"] };
    else if (key === "compaction") patch.agent!.compaction = { enabled: v !== "off" && v !== "false" };
    else if (key.startsWith("hotkey.")) patch.hotkeys = { ...patch.hotkeys, [key.slice(7)]: v || null };
    else if (key.startsWith("animations.") && key !== "animations.bar-pulse") {
      const id = key.slice(11).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      patch.animations = { ...patch.animations, [id]: v !== "off" && v !== "false" };
    }
    else if (key === "animations.bar-pulse") patch.animations = { ...patch.animations, barPulse: v as Settings["animations"]["barPulse"] };
    else if (key === "agent-name") patch.agentName = v;
    else if (key.startsWith("subagents.")) {
      const field = ({ model: "model", thinking: "thinking", "max-spend": "maxSpend", "max-minutes": "maxMinutes", "max-running": "maxRunning" } as const)[key.slice(10) as "model"];
      if (!field) fail(`Unknown subagents setting ${key}. Use subagents.model, subagents.thinking, subagents.max-spend, subagents.max-minutes or subagents.max-running.`);
      patch.subagents = { ...patch.subagents, [field]: field === "model" || field === "thinking" ? v : Number(v) } as SettingsPatch["subagents"];
    } else if (key === "tool-summary.every") patch.toolSummary = { ...patch.toolSummary, every: Number(v) };
    else if (key === "tool-summary.model") patch.toolSummary = { ...patch.toolSummary, model: v as Settings["toolSummary"]["model"] };
    else if (key === "tool-summary.thinking") patch.toolSummary = { ...patch.toolSummary, thinking: v as Settings["toolSummary"]["thinking"] };
    else if (key === "tool-summary.lines") patch.toolSummary = { ...patch.toolSummary, lines: Number(v) };
    else if (key === "tool-summary.prompt") patch.toolSummary = { ...patch.toolSummary, prompt: v, custom: v.trim() !== "" };
    else if (key === "tool-summary.custom") patch.toolSummary = { ...patch.toolSummary, custom: v === "true" || v === "on" };
    else if (key === "pages.label") patch.pages = { ...patch.pages, label: v };
    else if (key === "pages.folders") patch.pages = { ...patch.pages, folders: v === "true" || v === "on" };
    else if (key === "member-theme.accent") patch.memberTheme = { ...patch.memberTheme, accent: v };
    else if (key === "member-theme.tint") patch.memberTheme = { ...patch.memberTheme, tint: Number(v) };
    else if (key === "brand.icon" || key === "brand.favicon")
      // A value starting with @ is a file: brand.icon=@apps/web/public/icon.svg
      patch.brand = { ...patch.brand, [key.slice(6)]: v.startsWith("@") ? readFileSync(v.slice(1), "utf8") : v };
    else if (key.startsWith("kanban.")) {
      const k = key.slice(7).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()) as keyof KanbanSettings;
      const val = k === "pushOnMerge" ? v !== "off" && v !== "false" : k === "probeIntervalSec" ? Number(v) : v;
      patch.kanban = { ...patch.kanban, [k]: val };
    }
    else fail(`Unknown setting ${key}. Use theme, name, workspace, model, thinking, when-busy, tiers, thinking-display, compaction, hotkey.<action>, animations.<name>, animations.bar-pulse, agent-name, subagents.<field>, tool-summary.<field> or kanban.<field>.`);
  }
  return patch;
}

/** The list as an indented tree: folders first, then pages. */
function treeLines(tree: PageTree, parent: string | null = null, depth = 0): string[] {
  const pad = "  ".repeat(depth);
  return [
    ...tree.folders
      .filter((f) => f.parent === parent)
      .flatMap((f) => [`${pad}${f.id}/  ${f.title}`, ...treeLines(tree, f.id, depth + 1)]),
    ...tree.pages
      .filter((p: PageMeta) => p.folder === parent)
      .map((p) => `${pad}${p.id}  ${p.title}  v${p.version}  ${ago(p.updatedAt)} by ${p.by}`),
  ];
}

function openInBrowser(url: string): boolean {
  if (/^(off|0|false|no)$/i.test(process.env.TSF_OPEN ?? "")) return false;
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  try {
    execFileSync(opener, [url], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function authLogin(provider: ModelProvider, device: boolean) {
  const method = device ? "device_code" : "browser";
  const started = await api.call<AuthLoginState>("authLogin", {
    params: { provider },
    body: { method },
    timeoutMs: 30_000,
  });
  if (flags.json) return console.log(JSON.stringify(started, null, 2));
  if (started.status === "completed") return console.log(`Connected ${provider}.`);
  if (started.status === "failed") fail(started.error ?? `Login failed for ${provider}.`);

  let displayedUrl: string | undefined;
  let displayedInstructions: string | undefined;
  function showSignIn(login: AuthLoginState) {
    const url = login.verificationUri ?? login.url;
    if (url && displayedUrl !== url) {
      displayedUrl = url;
      console.log(`\nOpen this URL in your browser:\n${url}`);
      if (login.userCode) console.log(`Enter code: ${login.userCode}`);
      if (openInBrowser(url)) console.log("(Opened in your browser.)");
      if (login.method === "browser") console.log("If the redirect does not complete, paste the callback URL here.");
    }
    const instructions = login.instructions?.trim();
    if (login.status === "pending" && instructions && displayedInstructions !== instructions) {
      displayedInstructions = instructions;
      console.log(instructions);
    }
  }
  showSignIn(started);
  console.log("Waiting for sign-in (Ctrl+C to cancel).");

  const ctrl = new AbortController();
  const onSigint = () => {
    ctrl.abort();
  };
  process.once("SIGINT", onSigint);

  const rl = method === "browser" ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
  rl?.once("SIGINT", onSigint);
  rl?.on("line", (line) => {
    const code = line.trim();
    if (!code) return;
    const prevInstructions = displayedInstructions;
    displayedInstructions = undefined;
    void api
      .call<AuthLoginState>("authCode", { params: { provider }, body: { code } })
      .then(() => console.log("Submitted authorization code..."))
      .catch((err) => {
        displayedInstructions ??= prevInstructions;
        console.error(err instanceof Error ? err.message : String(err));
      });
  });

  try {
    for await (const frame of api.stream(ctrl.signal, 120_000)) {
      if (frame.type !== "state") continue;
      const login = frame.state.authLogin;
      if (login?.provider === provider) {
        if (login.status === "pending") showSignIn(login);
        if (login.status === "completed") {
          console.log(`\nConnected ${provider}.`);
          return;
        }
        if (login.status === "failed") fail(login.error ?? `Login failed for ${provider}.`);
        if (login.status === "cancelled") fail("Login cancelled.");
      } else if (frame.state.providers.find((p) => p.id === provider)?.configured) {
        console.log(`\nConnected ${provider}.`);
        return;
      } else {
        fail("Login cancelled.");
      }
    }
    fail("Lost the connection during sign-in. Check tsf auth status.");
  } catch (err) {
    if (ctrl.signal.aborted) {
      await api.call("authCancel", { params: { provider } }).catch(() => {});
      console.log("\nLogin cancelled.");
      process.exit(130);
    }
    throw err;
  } finally {
    process.removeListener("SIGINT", onSigint);
    rl?.close();
  }
}

const html = () => (flags.file ? readFileSync(String(flags.file), "utf8") : str(flags.html));

// fetch gives up on a response that takes over 300 seconds to start, so one request waits at most this long and longer
// waits poll.
const HELD_MS = 240_000;

/** Read a running run or subagent every 2 seconds until it ends or the wait is up. */
async function poll<T extends { status: string }>(value: T, until: number, read: () => Promise<T>): Promise<T> {
  while (value.status === "running" && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 2000));
    value = await read();
  }
  return value;
}

function runLines(run: JobRunInfo): string {
  return [
    `run ${run.id} of ${run.jobId} (${run.jobName})  ${run.status}  ${run.trigger}  ${usd(run.cost)}  ${duration((run.endedAt ?? Date.now()) - run.startedAt) || "0s"}${run.summary ? `\n  ${run.summary}` : ""}`,
    ...run.steps.map((s) => `  ${s.status === "done" ? "+" : s.status === "failed" ? "x" : "~"} ${s.key} (${s.kind})${s.cost ? ` ${usd(s.cost)}` : ""}${s.subagentId ? ` ${s.subagentId}` : ""}${s.note ? `: ${clip(s.note, 140)}` : ""}`),
    ...(run.error ? [`  error: ${run.error}`] : []),
  ].join("\n");
}

function subagentLines(x: SubagentInfo & { budget?: string }): string {
  return [
    `${x.id} ${x.name}  ${x.status}${x.stopReason ? ` (${x.stopReason})` : ""}  ${tierLabel(x.model)}  ${x.budget ?? `${usd(x.spend)} of ${usd(x.maxSpend)}`}`,
    `task: ${clip(x.prompt.replace(/\s+/g, " "), 300)}`,
    ...(x.result ? [`answer:\n${x.result}`] : x.status === "running" ? ["still working: tsf subagents show " + x.id] : []),
  ].join("\n");
}

async function main() {
  const [cmd = "help", sub, ...rest] = positionals;
  if (flags.help || cmd === "help") return console.log(HELP);
  if (!token && cmd !== "open" && cmd !== "health") fail(`No token. Start the factory once (just tsf up), or set TSF_TOKEN.`);

  switch (cmd) {
    case "health": {
      const until = Date.now() + Number(flags.wait ?? 0) * 1000;
      for (;;) {
        try {
          const h = await api.call<{ ok: boolean; name: string; version: string }>("health", { timeoutMs: 3000 });
          return out(h, () => `${h.name} is up (tsf ${h.version}) at ${baseUrl}`);
        } catch (error) {
          if (Date.now() > until) throw error;
          await new Promise((r) => setTimeout(r, 500));
        }
      }
    }
    case "status": {
      if (member) {
        const s = await api.call<FactoryState>("state");
        return out(s, () => stateLine(s));
      }
      // One block per member, the Lead first.
      const t = await team.call<TeamState>("teamGet");
      const ids = [t.lead, ...t.members.map((m) => m.id).filter((id) => id !== t.lead)];
      const states = await Promise.all(ids.map((id) => new TsfClient(baseUrl + memberBase(id), token).call<FactoryState>("state")));
      return out(states, () =>
        [
          `${t.name}: a small agent team of ${t.members.length}, ${t.openConversations} open ${t.openConversations === 1 ? "conversation" : "conversations"}`,
          ...states.map((s) => `\n[${s.member.role}] ${s.member.id}\n${stateLine(s, t.members.find((m) => m.id === s.member.id))}`),
        ].join("\n"),
      );
    }
    case "team": {
      if (sub === "send") {
        // Into a conversation the recipients may come from @mentions alone: tsf team send "@Member-2 how is it?" --conversation C-3
        const [to, ...words] = str(flags.conversation) && rest.length === 1 ? [undefined, ...rest] : rest;
        const text = words.join(" ").trim();
        if (!text || (!to && !str(flags.conversation))) fail('Usage: tsf team send <member,member|all> "<text>" [--title "<title>"] | tsf team send [<to>] "<text>" --conversation C-n');
        const body = { to: to ? to.split(",").map((x) => x.trim()) : undefined, text, title: str(flags.title), requestId: newRequestId() };
        const conversation = str(flags.conversation);
        if (!conversation && !body.title) fail("A new conversation needs --title. Continue one with --conversation C-n.");
        const sent = await (conversation
          ? team.call<{ conversation: Conversation; message: { id: string } }>("conversationPost", { params: { id: conversation }, body })
          : team.call<{ conversation: Conversation; message: { id: string } }>("conversationCreate", { body }));
        return out(sent, () => `Posted ${sent.message.id} in ${sent.conversation.id} "${sent.conversation.title}".`);
      }
      if (sub === "prompt") {
        if (rest[0] === "set") {
          if (!flags.file) fail("Usage: tsf team prompt set --file CONVERSATION_PROMPT.md");
          const p = await team.call<{ path: string; template: string }>("conversationPromptSet", { body: { template: readFileSync(String(flags.file), "utf8") } });
          return out(p, () => `Saved ${p.path}. Every member reads it from its next request.`);
        }
        const p = await team.call<{ path: string; template: string }>("conversationPromptGet");
        return out(p, () => `${p.path}\n\n${p.template}`);
      }
      if (sub === "name") {
        // The human engineer's name: how the team and the UI refer to you (Settings > Collaboration). "" clears it.
        if (rest.length) {
          const t = await team.call<TeamState>("teamPatch", { body: { engineerName: rest.join(" ") } });
          return out(t.settings, () => (t.settings.engineerName ? `Your name on ${t.name} is ${t.settings.engineerName}.` : "Cleared your name: the team shows you as You."));
        }
        const t = await team.call<TeamState>("teamGet");
        return out({ engineerName: t.settings.engineerName }, () => t.settings.engineerName || "(not set: the team shows you as You)");
      }
      if (sub === "colors") {
        // Your two colors when you are @mentioned and when a decision waits on you (Settings > Collaboration).
        if (rest.length) {
          const [primary, secondary] = rest;
          const t = await team.call<TeamState>("teamPatch", { body: { engineerColors: { primary, ...(secondary ? { secondary } : {}) } } });
          return out(t.settings.engineerColors, () => `Your colors: ${t.settings.engineerColors.primary} and ${t.settings.engineerColors.secondary}.`);
        }
        const t = await team.call<TeamState>("teamGet");
        return out(t.settings.engineerColors, () => `${t.settings.engineerColors.primary} ${t.settings.engineerColors.secondary}`);
      }
      if (sub) fail('Usage: tsf team | tsf team send <to> "<text>" | tsf team prompt [set --file f] | tsf team name ["<your name>"] | tsf team colors [<primary> <secondary>]');
      const t = await team.call<TeamState>("teamGet");
      return out(t, () =>
        [
          `${t.name}: ${t.members.length} members, ${t.openConversations} open ${t.openConversations === 1 ? "conversation" : "conversations"}`,
          ...t.members.map((m) => {
            const agent = m.agent.status === "idle" ? "idle" : `${m.agent.status}${m.agent.activity ? `: ${m.agent.activity}` : ""}`;
            const counts = Object.entries(m.view.counts).map(([k, n]) => `${n} ${n === 1 ? singular(k) : k}`).join(", ") || "empty";
            return [
              `\n${m.id.padEnd(10)} ${m.role}${m.lead ? " (Lead)" : ""}  "${m.name}"${m.agentName ? `, agent ${m.agentName}` : ""}  ${agent}`,
              `           ${m.description}`,
              ...(m.line ? [`           status ${m.line.state}: ${m.line.text}${m.line.conversationId ? ` (${m.line.conversationId})` : ""}, ${ago(m.line.at)}`] : []),
              `           ${m.view.label}: ${counts}  ${tierLabel(m.tier)}  ${m.cronOn} cron on  ${usd(m.spendToday)} today`,
              ...m.view.preview.map((i) => `             ${i.id}  ${i.title}${i.status ? `  ${i.status}` : ""}  ${ago(i.updatedAt)}`),
            ].join("\n");
          }),
          ...t.warnings.map((w) => `\nwarning    ${w}`),
        ].join("\n"),
      );
    }
    case "decisions": {
      const open = await team.call<TeamMessage[]>("decisionList");
      return out(open, () =>
        open.length
          ? open
              .map((m) => {
                const d = m.decision!;
                const how = d.options ? d.options.map((o, i) => `${i + 1} ${o}`).join(", ") : d.kind === "amount" ? `${d.min} to ${d.max} by ${d.step}${d.unit ? ` ${d.unit}` : ""}, suggests ${d.default}` : "yes or no";
                return `${m.id}  in ${m.conversationId}, ${d.kind} from ${m.from}, ${ago(m.at)}\n      ${d.question}\n      ${how}, or --other "<your words>"`;
              })
              .join("\n")
          : "No decisions wait on you.",
      );
    }
    case "decide": {
      const id = sub;
      const words = rest;
      if (!id || (!words.length && !flags.other && !flags.ignore)) fail('Usage: tsf decide <M-n> <answer> [--other "<text>"] | tsf decide <M-n> --ignore');
      const asked = (await team.call<TeamMessage[]>("decisionList")).find((m) => m.id.toUpperCase() === id.toUpperCase());
      if (!asked) fail(`${id} is not a decision waiting on you. tsf decisions lists them.`);
      const d = asked!.decision!;
      const text = words.join(" ");
      const value = d.kind === "multi" ? text.split(",").map((x) => x.trim()).filter(Boolean) : d.kind === "amount" ? Number(text) : text;
      const r = await team.call<{ message: TeamMessage; answer?: TeamMessage }>("conversationDecide", { params: { id: asked!.conversationId, mid: asked!.id }, body: { ...(text ? { value } : {}), other: str(flags.other), ...(flags.ignore ? { ignored: true } : {}) } });
      const t = await team.call<TeamState>("teamGet");
      return out(r, () => `Decided ${r.message.id}: ${decisionAnswerText(d, r.message.decision!.answer!)}. ${r.answer ? `${senderRole(t.settings, asked!.from)} gets it as your message (${r.answer.id}).` : "Nobody was told: it did not block."}`);
    }
    case "conversations": {
      const t = await team.call<TeamState>("teamGet");
      const role = (id: string) => senderRole(t.settings, id);
      const row = (c: Conversation) =>
        `${c.id.padEnd(5)} ${c.status.padEnd(7)} ${c.kind.padEnd(6)} ${String(c.messageCount).padStart(3)} msgs  ${ago(c.updatedAt).padEnd(8)}  ${c.title}  (${c.participants.map(role).join(", ")})${c.archivedAt ? "  archived" : ""}${c.summary ? `\n      summary: ${c.summary}` : ""}`;
      if (!sub) {
        const list = await team.call<Conversation[]>("conversationList", { query: { status: str(flags.status), archived: flags.archived ? "only" : flags.all ? "include" : undefined } });
        return out(list, () => (list.length ? list.map(row).join("\n") : "No conversations yet. Ask the Lead to get the team working."));
      }
      const id = /^C-\d+$/i.test(sub) ? sub : rest[0];
      if (!id) fail(`Usage: tsf conversations ${sub} <C-n>`);
      const change =
        sub === "close"
          ? { status: "done", summary: str(flags.summary) ?? fail('Closing takes a one-line summary: --summary "<where it landed>"') }
          : sub === "rename"
            ? { title: str(flags.title) ?? fail('Usage: tsf conversations rename <C-n> --title "<title>"') }
            : sub === "wait"
              ? { status: "waiting" }
              : sub === "reopen"
                ? { status: "open" }
                : sub === "archive" || sub === "unarchive"
                  ? { archived: sub === "archive" }
                  : undefined;
      if (change) {
        const c = await team.call<Conversation>("conversationUpdate", { params: { id: id! }, body: change });
        return out(c, () => row(c));
      }
      const d = await team.call<ConversationDetail>("conversationGet", { params: { id: id! }, query: { limit: str(flags.limit) ?? 20 } });
      return out(d, () =>
        [
          row(d),
          ...(d.earlier ? [`  (${d.earlier} earlier messages)`] : []),
          ...d.messages.map((m) => `\n${m.id} ${role(m.from)} to ${m.to.map(role).join(", ")}, ${ago(m.at)}${m.refs.length ? `  refs ${m.refs.map((r) => `${r.member}:${r.item}`).join(", ")}` : ""}\n${m.text}`),
        ].join("\n"),
      );
    }
    case "send": {
      const content = [sub, ...rest].filter(Boolean).join(" ").trim();
      const images: string[] = [];
      for (const fpath of (str(flags.image) ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
        if (!existsSync(fpath)) fail(`No image at ${fpath}`);
        const data = `data:application/octet-stream;base64,${readFileSync(fpath).toString("base64")}`;
        images.push((await api.call<UploadResult>("upload", { body: { data } })).file);
      }
      if (!content && !images.length) fail('Usage: tsf send "<message>" [--wait 120] [--image a.png,b.png]');
      const waitMs = flags.wait !== undefined ? Math.round(Number(flags.wait || 120) * 1000) : 0;
      // The same request id never sends twice, so a long wait repeats the request in held slices until the answer.
      const requestId = newRequestId();
      const until = Date.now() + waitMs;
      const ask = (ms: number) =>
        api.call<SendResult>("send", {
          body: { content, mode: flags.steer ? "steer" : undefined, pageId: str(flags.page), images: images.length ? images : undefined, requestId, waitMs: ms },
          timeoutMs: ms + 30_000,
        });
      let result = await ask(Math.min(waitMs, HELD_MS));
      while ((result.status === "pending" || result.status === "queued") && Date.now() < until) result = await ask(Math.min(until - Date.now(), HELD_MS));
      return out(result, () =>
        result.status === "done"
          ? (result.answer?.text ?? "")
          : result.status === "unanswered"
            ? `Unanswered: ${result.reason}`
            : `Submission ${result.submissionId} ${result.status}. Follow it with: tsf watch`,
      );
    }
    case "watch":
      return watch();
    case "transcript": {
      const res = await fetch(`${memberUrl}/v1/agent/transcript?format=markdown`, { headers: { authorization: `Bearer ${token}` } });
      if (!res.ok) fail(`Transcript failed: ${res.status}`);
      return console.log(await res.text());
    }
    case "abort":
      await api.call("abort");
      return console.log("Stopped the agent's current work.");
    case "compact": {
      const r = await api.call<{ taskId: number }>("compact", { body: {} });
      return out(r, () => `Compaction task ${r.taskId} started in the background.`);
    }
    case "reset":
      await api.call("reset");
      return console.log("New context started. Earlier messages stay stored.");
    case "token":
      return console.log(token);
    case "open": {
      if (!token) fail("No token yet. Start the factory once: just tsf up");
      const endpoint = `${baseUrl}/auth?token=${encodeURIComponent(token!)}`;
      if (flags.print) return console.log(endpoint);
      if (/^(off|0|false|no)$/i.test(process.env.TSF_OPEN ?? "")) {
        return console.log(`The factory is at ${baseUrl}. Browser opening is off (TSF_OPEN=off); tsf open --print gives a sign-in link.`);
      }
      const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
      try {
        execFileSync(opener, [endpoint], { stdio: "ignore" });
        return console.log(`Opened ${baseUrl}`);
      } catch {
        return console.log(`No browser here. The factory is at ${baseUrl}; tsf open --print gives a sign-in link.`);
      }
    }
    case "cron": {
      if (!sub || sub === "list") {
        const jobs = await api.call<CronStatus[]>("cronList");
        const line = (j: CronStatus) =>
          `${j.id}  ${j.enabled ? "on " : "off"}  ${j.schedule}  (${j.description}${j.enabled ? `, next ${until(j.nextRun)}` : ""}${j.suggested ? ", suggested by its job" : ""})\n    ${j.job ? `job ${j.job}${j.jobInfo ? `: ${clip(j.jobInfo.description, 140)}` : ""}` : clip(j.prompt, 160)}${j.error ? `\n    error: ${j.error}` : ""}`;
        const prompts = jobs.filter((j) => j.kind === "prompt");
        const cronJobs = jobs.filter((j) => j.kind === "job");
        return out(jobs, () => [`Cron prompts${prompts.length ? "" : ": none"}`, ...prompts.map(line), "", `Cron jobs${cronJobs.length ? "" : ": none"}`, ...cronJobs.map(line)].join("\n"));
      }
      const id = rest[0];
      if (sub === "add") {
        const job = await api.call<CronJob>("cronCreate", {
          body: { id: str(flags.id), name: str(flags.name), schedule: str(flags.schedule), prompt: str(flags.prompt), job: str(flags.job), enabled: !flags.off },
        });
        return out(job, () => `Created cron ${job.job ? `job ${job.id} running ${job.job}` : `prompt ${job.id}`}: ${job.schedule}, ${job.enabled ? "on" : "off"}.`);
      }
      if (!id) fail(`Usage: tsf cron ${sub} <id>`);
      if (sub === "update") {
        const prompt = str(flags.prompt);
        const job = await api.call<CronJob>("cronUpdate", {
          params: { id },
          body: {
            name: str(flags.name),
            schedule: str(flags.schedule),
            prompt,
            job: str(flags.job) ?? (prompt === undefined ? undefined : ""),
            enabled: flags.on ? true : flags.off ? false : undefined,
          },
        });
        return out(job, () => `Updated ${job.id}: ${job.schedule}, ${job.enabled ? "on" : "off"}.`);
      }
      if (sub === "run") {
        const waitMs = flags.wait !== undefined ? Math.round(Number(flags.wait || 120) * 1000) : 0;
        const r = await api.call<Partial<SendResult> & { submissionId: number; jobRunId?: number; run?: JobRunInfo }>("cronRun", { params: { id }, body: { waitMs }, timeoutMs: waitMs + 30_000 });
        return out(r, () =>
          r.run
            ? runLines(r.run)
            : r.status === "done"
            ? (r.answer?.text ?? "")
            : r.status === "unanswered"
              ? `Unanswered: ${r.reason}`
              : `Sent ${id} to the agent (submission ${r.submissionId}). Follow it with: tsf watch`,
        );
      }
      if (sub === "rm") {
        await api.call("cronDelete", { params: { id } });
        return console.log(`Deleted ${id}.`);
      }
      return fail(`Unknown cron command ${sub}`);
    }
    case "components": {
      if (!sub || sub === "list") {
        const list = await api.call<PageComponent[]>("componentList");
        return out(list, () => list.map((c) => `${c.name.padEnd(22)} ${c.builtIn ? "built in" : "stashed "}  ${c.description}`).join("\n") || "The stash is empty.");
      }
      const name = rest[0] ?? fail(`Usage: tsf components ${sub} <name>`);
      if (sub === "show") {
        const c = (await api.call<PageComponent[]>("componentList")).find((x) => x.name === name) ?? fail(`No component ${name}`);
        return out(c, () => `${c.name}: ${c.description}\n\n${c.html}`);
      }
      if (sub === "rm") {
        await api.call("componentDelete", { params: { name } });
        return console.log(`Deleted ${name}.`);
      }
      return fail(`Unknown components command ${sub}`);
    }
    case "jobs": {
      if (!sub || sub === "list") {
        const jobs = await api.call<JobInfo[]>("jobList");
        const runs = await api.call<JobRunInfo[]>("jobRuns", { query: { limit: 50 } });
        return out({ jobs, runs }, () =>
          jobs.length
            ? jobs
                .map((j) => {
                  const last = runs.find((r) => r.jobId === j.id);
                  return `${j.id}  ${j.name}${j.schedule ? `  suggests ${j.schedule}` : ""}${j.error ? `  does not load: ${j.error}` : ""}\n    ${clip(j.description, 160)}${last ? `\n    last run ${last.id} ${last.status} ${ago(last.startedAt)} ${usd(last.cost)}${last.summary ? `: ${clip(last.summary, 100)}` : ""}` : ""}`;
                })
                .join("\n")
            : "No jobs. A job is a file in .tsf/apps/tsf-server/jobs/.",
        );
      }
      if (sub === "run") {
        const id = rest[0] ?? fail("Usage: tsf jobs run <job id> [--input '{...}'] [--wait 300]");
        const waitMs = flags.wait !== undefined ? Math.round(Number(flags.wait || 300) * 1000) : 0;
        const input = flags.input ? JSON.parse(String(flags.input)) : undefined;
        const until = Date.now() + waitMs;
        const first = Math.min(waitMs, HELD_MS);
        let run = await api.call<JobRunInfo>("jobRun", { params: { id }, body: { input, waitMs: first, requestId: newRequestId() }, timeoutMs: first + 30_000 });
        run = await poll(run, until, () => api.call<JobRunInfo>("jobRunGet", { params: { id: run.id } }));
        return out(run, () => (run.status === "running" && !waitMs ? `Started run ${run.id}. Follow it with: tsf jobs show ${run.id}` : runLines(run)));
      }
      if (sub === "runs") {
        const runs = await api.call<JobRunInfo[]>("jobRuns", { query: { job: str(flags.job), limit: 20 } });
        return out(runs, () => runs.map((r) => `${String(r.id).padStart(4)}  ${r.jobId.padEnd(16)} ${r.status.padEnd(8)} ${r.trigger.padEnd(6)} ${ago(r.startedAt).padEnd(9)} ${usd(r.cost).padStart(8)}  ${clip(r.summary ?? r.error ?? "", 70)}`).join("\n") || "No job runs.");
      }
      const runId = rest[0] ?? fail(`Usage: tsf jobs ${sub} <run id>`);
      if (sub === "show") {
        const run = await api.call<JobRunInfo>("jobRunGet", { params: { id: runId } });
        return out(run, () => runLines(run));
      }
      if (sub === "stop") {
        const run = await api.call<JobRunInfo>("jobRunStop", { params: { id: runId } });
        return out(run, () => runLines(run));
      }
      return fail(`Unknown jobs command ${sub}`);
    }
    case "subagents": {
      if (!sub || sub === "list") {
        const list = await api.call<SubagentInfo[]>("subagentList");
        return out(list, () => list.map((x) => `${x.id.padEnd(6)} ${x.status.padEnd(8)} ${tierLabel(x.model).padEnd(14)} ${usd(x.spend).padStart(8)} of ${usd(x.maxSpend)}  ${ago(x.startedAt).padEnd(9)} ${x.name}`).join("\n") || "No subagents.");
      }
      if (sub === "run") {
        const waitMs = flags.wait !== undefined ? Math.round(Number(flags.wait || 300) * 1000) : 0;
        const list = (v: unknown) => (typeof v === "string" && v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined);
        const until = Date.now() + waitMs;
        const info = await api.call<SubagentInfo>("subagentRun", {
          body: {
            name: str(flags.name),
            prompt: str(flags.prompt),
            systemPrompt: str(flags.system),
            model: str(flags.model),
            extensions: list(flags.extensions),
            tools: list(flags.tools),
            maxSpend: flags["max-spend"] !== undefined ? Number(flags["max-spend"]) : undefined,
            maxMinutes: flags.minutes !== undefined ? Number(flags.minutes) : undefined,
            waitMs: Math.min(waitMs, HELD_MS),
            requestId: newRequestId(),
          },
          timeoutMs: Math.min(waitMs, HELD_MS) + 30_000,
        });
        const done = await poll(info, until, () => api.call<SubagentInfo>("subagentGet", { params: { id: info.id } }));
        return out(done, () => subagentLines(done));
      }
      const id = rest[0] ?? fail(`Usage: tsf subagents ${sub} <id>`);
      if (sub === "show") {
        const info = await api.call<SubagentInfo & { budget: string; items: TranscriptItem[] }>("subagentGet", { params: { id } });
        return out(info, () => subagentLines(info));
      }
      if (sub === "stop") {
        const info = await api.call<SubagentInfo>("subagentStop", { params: { id } });
        return out(info, () => subagentLines(info));
      }
      return fail(`Unknown subagents command ${sub}`);
    }
    case "prefs": {
      const state = await api.call<FactoryState>("state");
      if (!sub || sub === "list") {
        const loaded = new Set(state.preferencesLoaded.ids);
        return out(state.preferences, () =>
          state.preferences
            .map((p) => `${p.id.padEnd(8)} ${weightLabel(p.weight).padEnd(4)} ${p.load === "lazy" ? `lazy (when ${p.condition})` : "eager"}  ${loaded.has(p.id) ? "in context" : "next context"}  ${p.source}${p.page ? ` in ${p.page.title}` : ""}\n    ${p.text}`)
            .join("\n") || "No preferences.",
        );
      }
      if (sub === "add") {
        const p = await api.call<Preference>("preferenceCreate", {
          body: { text: str(flags.text), weight: Number(flags.weight ?? 1), load: flags.lazy ? "lazy" : "eager", condition: str(flags.when) },
        });
        return out(p, () => `Saved ${p.id} ${weightLabel(p.weight)} ${p.load}. It loads into the agent's context at the next context; tsf prefs load does it now.`);
      }
      if (sub === "rate") {
        // The thumbs in a page, from the terminal: tsf prefs rate <page id> "<what it's>" <weight -3 to 3, 0 clears>
        const [pageId, text, weight] = rest;
        if (!pageId || !text || weight === undefined) fail('Usage: tsf prefs rate <page id> "<what it is>" <-3 to 3>');
        const r = await api.call<{ preference: Preference | null }>("preferenceRate", { body: { pageId, text, weight: Number(weight) } });
        return out(r, () => (r.preference ? `Rated ${weightLabel(r.preference.weight)}: ${r.preference.text} (${r.preference.id})` : `Cleared the rating: ${text}`));
      }
      if (sub === "load") {
        const r = await api.call<{ eager: number; lazy: number }>("preferenceLoad");
        return out(r, () => `Loaded ${r.eager} eager and ${r.lazy} lazy preferences into the agent's context.`);
      }
      const id = rest[0] ?? fail(`Usage: tsf prefs ${sub} <id>`);
      if (sub === "update") {
        const p = await api.call<Preference>("preferenceUpdate", { params: { id }, body: { text: str(flags.text), weight: flags.weight !== undefined ? Number(flags.weight) : undefined } });
        return out(p, () => `Updated ${p.id}: ${weightLabel(p.weight)} ${p.text}`);
      }
      if (sub === "rm") {
        await api.call("preferenceDelete", { params: { id } });
        return console.log(`Deleted ${id}.`);
      }
      return fail(`Unknown prefs command ${sub}`);
    }
    case "classify": {
      const raw = str(flags.state) ?? "";
      let state: unknown = raw;
      try {
        state = JSON.parse(raw);
      } catch {}
      const questions = ((flags.question as string[] | undefined) ?? []).map((q) => {
        const [id, type, instructions, extra] = q.split(":");
        if (!id || !instructions || !["noul", "choice", "score"].includes(type)) fail(`A question is "id:noul|choice|score:instructions[:options]", got "${q}"`);
        if (type === "choice") return { id, type, instructions, options: Object.fromEntries((extra ?? "").split(",").map((o) => o.split("="))) };
        if (type === "score") return { id, type, instructions, levels: (extra ?? "").split(",") };
        return { id, type, instructions };
      });
      if (!questions.length) fail('Usage: tsf classify --state "<json or text>" --question "id:noul:Is it an incident?"');
      const r = await api.call<{ answers: Record<string, { type: string; noul?: number; choice?: string; score?: number; confidence?: number }>; cost: number; model: string; ms: number }>("classify", {
        body: { state: { state }, questions, caller: "cli" },
      });
      return out(r, () =>
        [
          ...Object.entries(r.answers).map(([id, a]) => (a.type === "noul" ? `${id}: ${a.noul?.toFixed(2)}` : a.type === "choice" ? `${id}: ${a.choice} (confidence ${a.confidence?.toFixed(2)})` : `${id}: ${a.score?.toFixed(2)} (confidence ${a.confidence?.toFixed(2)})`)),
          `${r.model}, ${r.ms}ms, ${usd(r.cost)}`,
        ].join("\n"),
      );
    }
    case "pages": {
      if (!sub || sub === "list") {
        const tree = await api.call<PageTree>("pageList");
        return out(tree, () => treeLines(tree).join("\n") || "No pages.");
      }
      if (sub === "add") {
        const page = await api.call<Page>("pageCreate", { body: { title: str(flags.title), html: html(), folder: str(flags.folder) } });
        return out(page, () => `Created page ${page.id}.`);
      }
      const id = rest[0] ?? fail(`Usage: tsf pages ${sub} <id>`);
      if (sub === "show") {
        const page = await api.call<Page>("pageGet", { params: { id } });
        return out(page, () => page.html);
      }
      if (sub === "update") {
        const page = await api.call<Page>("pageUpdate", {
          params: { id },
          body: { title: str(flags.title), html: html(), folder: flags.top ? null : str(flags.folder) },
        });
        return out(page, () => `Updated ${page.id}, version ${page.version}.`);
      }
      if (sub === "rm") {
        await api.call("pageDelete", { params: { id } });
        return console.log(`Deleted page ${id}.`);
      }
      return fail(`Unknown pages command ${sub}`);
    }
    case "folders": {
      if (sub === "add") {
        const folder = await api.call<Folder>("folderCreate", { body: { title: str(flags.title), parent: str(flags.parent) } });
        return out(folder, () => `Created folder ${folder.id}.`);
      }
      const id = rest[0] ?? fail(`Usage: tsf folders ${sub ?? "add"} <id>`);
      if (sub === "update") {
        const folder = await api.call<Folder>("folderUpdate", {
          params: { id },
          body: { title: str(flags.title), parent: flags.top ? null : str(flags.parent) },
        });
        return out(folder, () => `Updated folder ${folder.id}.`);
      }
      if (sub === "rm") {
        const removed = await api.call<{ folders: string[]; pages: string[] }>("folderDelete", { params: { id } });
        return out(removed, () => `Deleted folder ${id}, ${removed.folders.length - 1} folders and ${removed.pages.length} pages inside it.`);
      }
      return fail(`Unknown folders command ${sub}`);
    }
    case "snippets": {
      const text = () => (flags.file ? readFileSync(String(flags.file), "utf8") : str(flags.text));
      if (!sub || sub === "list") {
        const snippets = await api.call<Snippet[]>("snippetList");
        return out(snippets, () => snippets.map((s) => `${s.id}  ${s.enabled ? "on " : "off"}  ${s.title}\n    ${clip(s.text.replace(/\s+/g, " "), 140)}`).join("\n") || "No snippets.");
      }
      if (sub === "add") {
        const s = await api.call<Snippet>("snippetCreate", { body: { title: str(flags.title), text: text(), enabled: !flags.off } });
        return out(s, () => `Created snippet ${s.id}, ${s.enabled ? "on" : "off"}.`);
      }
      const id = rest[0] ?? fail(`Usage: tsf snippets ${sub} <id>`);
      if (sub === "show") {
        const s = (await api.call<Snippet[]>("snippetList")).find((x) => x.id === id) ?? fail(`No snippet ${id}`);
        return out(s, () => s.text);
      }
      if (sub === "update") {
        const s = await api.call<Snippet>("snippetUpdate", {
          params: { id },
          body: { title: str(flags.title), text: text(), enabled: flags.on ? true : flags.off ? false : undefined },
        });
        return out(s, () => `Updated snippet ${s.id}, ${s.enabled ? "on" : "off"}.`);
      }
      if (sub === "rm") {
        await api.call("snippetDelete", { params: { id } });
        return console.log(`Deleted snippet ${id}.`);
      }
      return fail(`Unknown snippets command ${sub}`);
    }
    case "themes": {
      const json = () => (flags.file ? (JSON.parse(readFileSync(String(flags.file), "utf8")) as Partial<CustomTheme>) : {});
      if (!sub || sub === "list") {
        const t = await api.call<{ current: string; builtIn: { id: string; mode: string }[]; custom: CustomTheme[] }>("themeList");
        const mark = (id: string) => (id === t.current ? "*" : " ");
        return out(t, () => [...t.builtIn.map((b) => `${mark(b.id)} ${b.id}  ${b.mode}  built-in`), ...t.custom.map((c) => `${mark(c.id)} ${c.id}  ${c.mode}  custom: ${c.name}`)].join("\n"));
      }
      if (sub === "add") {
        const body = { ...json(), name: str(flags.name) ?? json().name, base: str(flags.base), apply: !!flags.apply };
        const t = await api.call<CustomTheme>("themeCreate", { body });
        return out(t, () => `Created theme ${t.id}${flags.apply ? ", now in use" : ""}.`);
      }
      const id = rest[0] ?? fail(`Usage: tsf themes ${sub} <id>`);
      if (sub === "show") {
        const t = (await api.call<{ custom: CustomTheme[] }>("themeList")).custom.find((c) => c.id === id) ?? fail(`No custom theme ${id}`);
        return console.log(JSON.stringify(t, null, 2));
      }
      if (sub === "update") {
        const t = await api.call<CustomTheme>("themeUpdate", { params: { id }, body: json() });
        return out(t, () => `Updated theme ${t.id}.`);
      }
      if (sub === "rm") {
        await api.call("themeDelete", { params: { id } });
        return console.log(`Deleted theme ${id}.`);
      }
      return fail(`Unknown themes command ${sub}`);
    }
    case "settings": {
      if (sub === "set") {
        const s = await api.call<Settings>("settingsPatch", { body: settingsPatch(rest) });
        return out(s, () => `Saved. Theme ${s.theme}, ${tierLabel(s.agent.model)}, thinking ${s.agent.thinking}, workspace ${s.workspace}.`);
      }
      const s = await api.call<Settings>("settingsGet");
      return console.log(JSON.stringify(s, null, 2));
    }
    case "auth": {
      if (!sub || sub === "status") {
        const auth = await api.call<AuthState>("authStatus");
        return out(auth, () =>
          auth.providers
            .map((p) => {
              const model = p.configured ? `connected (${p.source ?? p.authType})` : "not connected";
              const count = p.models?.length ? `, ${p.models.length} model${p.models.length === 1 ? "" : "s"}` : "";
              const status = p.status ? `  [${p.status}: ${p.reason ?? ""}]` : "";
              return `${p.id.padEnd(14)} ${model}${count}${status}`;
            })
            .join("\n"),
        );
      }
      const provider = (rest[0] ?? (sub === "refresh" ? "antigravity" : "openai-codex")) as ModelProvider;
      if (sub === "login") return authLogin(provider, !!flags.device);
      if (sub === "test") {
        const id = rest[0] ?? fail("Usage: tsf auth test <provider>");
        const result = await api.call<ProviderTestResult>("authTest", { params: { provider: id }, timeoutMs: 60_000 });
        if (result.status === "unauthorized" && /No API key/.test(result.reason)) {
          out(result, () => `${id} cannot be tested: ${result.reason}`);
        } else {
          out(result, () => `${id} ${result.ok ? "ok" : result.status}${result.model ? ` (${result.model})` : ""}: ${result.reason}`);
        }
        // Non-zero so scripts can gate on `tsf auth test`.
        return process.exit(result.ok ? 0 : 1);
      }
      if (sub === "refresh") {
        const auth = await api.call<AuthState>("authRefresh", { params: { provider }, timeoutMs: 30_000 });
        return out(auth, () => {
          const entry = auth.providers.find((p) => p.id === provider);
          const models = entry?.models ?? [];
          const status = entry?.status ? ` [${entry.status}${entry.reason ? `: ${entry.reason}` : ""}]` : "";
          return `Refreshed ${provider} models (${models.length})${status}${models.length ? `: ${models.map((m) => m.id).join(", ")}` : ""}`;
        });
      }
      if (sub === "logout") {
        const auth = await api.call<AuthState>("authLogout", { params: { provider } });
        return out(auth, () => `Signed out of ${provider}.`);
      }
      return fail(
        `Unknown auth command ${sub}. Use: tsf auth [status | login [openai-codex|antigravity] [--device] | refresh [antigravity|<relay id>] | test <provider> | logout [openai-codex|antigravity]]`,
      );
    }
    case "tools":
    case "extensions": {
      const s = await api.call<FactoryState>("state");
      if (sub === "on" || sub === "off") {
        const name = rest[0] ?? fail(`Usage: tsf ${cmd} ${sub} <name>`);
        await api.call(cmd === "tools" ? "toolSet" : "extensionSet", { params: { name }, body: { enabled: sub === "on" } });
        return console.log(`${name} ${sub}.`);
      }
      if (cmd === "tools") return out(s.tools, () => s.tools.map((t) => `${t.enabled ? "on " : "off"}  ${t.name.padEnd(14)} ${t.extension}`).join("\n"));
      return out(s.extensions, () => s.extensions.map((e) => `${e.enabled ? "on " : "off"}  ${e.name.padEnd(14)} ${e.tools.join(", ")}`).join("\n"));
    }
    case "prompt": {
      if (sub === "set") {
        if (!flags.file) fail("Usage: tsf prompt set --file SYSTEM_PROMPT.md");
        const info = await api.call<PromptInfo>("promptSet", { body: { template: readFileSync(String(flags.file), "utf8") } });
        return out(info, () => `Saved ${info.path}. ${tokens(info.tokens)} tokens rendered.`);
      }
      const info = await api.call<PromptInfo>("promptGet");
      return out(info, () => (flags.rendered ? info.rendered : `${info.path}\n\n${info.template}`));
    }
    case "traces": {
      const s = await api.call<FactoryState>("state");
      const label = (m: string) => modelLabel(s.settings.models.stack, m, s.settings.models.showAsTiers);
      if (sub && /^\d+$/.test(sub)) {
        const d = await api.call<TraceDetail>("trace", { params: { id: sub } });
        return out(d, () =>
          [
            `run ${d.run.id}  ${d.run.source}:${d.run.label}  ${d.run.status}  ${usd(d.run.cost)}  ${duration(d.run.endedAt - d.run.startedAt)}`,
            `prompt  ${clip(d.run.prompt, 300)}`,
            ...d.steps.map((st) =>
              st.kind === "model"
                ? `  model ${label(st.name)}  ${tokens((st.tokens?.input ?? 0) + (st.tokens?.cacheRead ?? 0))} in  ${tokens(st.tokens?.output ?? 0)} out  ${usd(st.cost)}`
                : `  tool  ${st.name}${st.isError ? " (error)" : ""}  ${duration(st.durationMs)}  ${clip(st.preview.replace(/\s+/g, " "), 100)}`,
            ),
          ].join("\n"),
        );
      }
      const page = await api.call<TracesPage>("traces", {
        query: { hours: flags.hours === undefined ? 24 : Number(flags.hours), source: str(flags.source), q: str(flags.q), limit: 20 },
      });
      const st = page.stats;
      return out(page, () =>
        [
          `${st.runs} runs  ${usd(st.cost)}  ${tokens(st.tokens.input + st.tokens.cacheRead + st.tokens.cacheWrite)} in  ${tokens(st.tokens.output)} out  ${st.toolCalls} tool calls  ${st.errors} ${st.errors === 1 ? "error" : "errors"}`,
          ...page.runs.map((r) => `${String(r.id).padStart(5)}  ${ago(r.startedAt).padEnd(8)} ${r.source.padEnd(5)} ${r.status.padEnd(8)} ${usd(r.cost).padStart(8)}  ${clip(r.prompt.replace(/\s+/g, " "), 70)}`),
        ].join("\n"),
      );
    }
    case "reports": {
      const [id, run, group] = rest;
      if ((sub !== "archive-group" && sub !== "restore-group") || !id || !run || !group)
        fail("Usage: tsf reports archive-group|restore-group <report> <run> <group>");
      const archived = sub === "archive-group";
      const result = await api.call("learningGroupArchive", { params: { id }, body: { run: Number(run), group, archived } });
      return out(result, () => archived ? "Группа в архиве." : "Группа возвращена в отчёт.");
    }
    case "tickets": {
      if (!sub || sub === "list") {
        const list = await api.call<TicketMeta[]>("ticketList");
        return out(list, () =>
          list.length
            ? list
                .map(
                  (t) =>
                    `${t.id.padEnd(28)} ${t.status.padEnd(15)} ${t.priority.padEnd(7)} ${t.planDone}/${t.planTotal}  ${t.title}${t.gateStatus ? `  [gate:${t.gateStatus}]` : ""}`,
                )
                .join("\n")
            : "No tickets.",
        );
      }
      if (sub === "from-report") {
        const [id, run, group] = rest;
        if (!id || !run || !group) fail("Usage: tsf tickets from-report <report> <run> <group>");
        const t = await api.call<Ticket>("learningTicket", { params: { id }, body: { run: Number(run), group } });
        return out(t, () => `${t.id} (${t.status})`);
      }
      if (sub === "show" || sub === "get") {
        const id = rest[0] ?? fail("Usage: tsf tickets show <id>");
        const t = await api.call<Ticket>("ticketGet", { params: { id } });
        return out(t, () =>
          [
            `${t.id}  [${t.status}]  priority:${t.priority}  ${t.title}`,
            ...(t.branch ? [`branch: ${t.branch}  worktree: ${t.worktree ?? "-"}`] : []),
            ...(t.mergedCommit ? [`merged: ${t.mergedCommit}`] : []),
            ...(t.deployedCommit ? [`deployed: ${t.deployedCommit}`] : []),
            ...(t.deployError ? [`deployError: ${t.deployError}`] : []),
            ...(t.gate
              ? [
                  `gate: ${t.gate.status} (${t.gate.kind ?? "approval"}, ${t.gate.commit.slice(0, 9)})`,
                  ...(t.gate.kind === "question" ? [formatGateQuestions(t.gate)] : [t.gate.question]),
                  ...(t.gate.command ? [t.gate.command.impact, t.gate.command.account, t.gate.command.cwd, t.gate.command.script,
                    t.gate.command.outcome ? COMMAND_OUTCOMES[t.gate.command.outcome] : "Respond in the ticket or private Telegram chat."] : []),
                  ...(t.gate.kind === "question"
                    ? (() => {
                        const ans = formatGateAnswers(t.gate.questions, t.gate.answers, t.gate.note);
                        return ans ? [`answers:\n${ans}`] : [];
                      })()
                    : t.gate.note
                      ? [`note: ${t.gate.note}`]
                      : []),
                ]
              : []),
            ...(t.description ? ["", t.description] : []),
            ...(t.plan.length ? ["", "Plan:", ...t.plan.map((s) => `  [${s.done ? "x" : " "}] ${s.text}`)] : []),
            ...(t.proofs.length ? ["", "Proofs:", ...t.proofs.map((p) => `  ${p.url}  ${p.caption}`)] : []),
            ...(t.notes.length ? ["", "Notes:", ...t.notes.slice(-10).map((n) => `  [${n.by}] ${n.text}`)] : []),
          ].join("\n"),
        );
      }
      if (sub === "add") {
        const title = str(flags.title) ?? fail("Usage: tsf tickets add --title <t> [--file spec.md | --description <md>] [--status queue] [--priority normal]");
        const description = flags.file ? readFileSync(String(flags.file), "utf8") : str(flags.description);
        const t = await api.call<Ticket>("ticketCreate", {
          body: {
            id: str(flags.id),
            title,
            description,
            status: str(flags.status) as TicketStatus | undefined,
            priority: str(flags.priority) as TicketPriority | undefined,
          },
        });
        return out(t, () => `Created ticket ${t.id} (${t.status}).`);
      }
      if (sub === "update") {
        const id = rest[0] ?? fail("Usage: tsf tickets update <id> [--title] [--status] [--priority] [--file | --description]");
        const description = flags.file ? readFileSync(String(flags.file), "utf8") : str(flags.description);
        const t = await api.call<Ticket>("ticketUpdate", {
          params: { id },
          body: {
            title: str(flags.title),
            description,
            status: str(flags.status) as TicketStatus | undefined,
            priority: str(flags.priority) as TicketPriority | undefined,
          },
        });
        return out(t, () => `Updated ticket ${t.id} (${t.status}, ${t.priority}).`);
      }
      if (sub === "move") {
        const [id, status] = rest;
        if (!id || !status) fail("Usage: tsf tickets move <id> <status>");
        const t = await api.call<Ticket>("ticketUpdate", { params: { id }, body: { status } });
        return out(t, () => `Moved ${t.id} to ${t.status}.`);
      }
      if (sub === "note") {
        const id = rest[0] ?? fail('Usage: tsf tickets note <id> "<text>"');
        const text = rest.slice(1).join(" ") || str(flags.note) || fail('Usage: tsf tickets note <id> "<text>"');
        const t = await api.call<Ticket>("ticketNote", { params: { id }, body: { text } });
        return out(t, () => `Added note to ${t.id}.`);
      }
      if (sub === "approve" || sub === "reject" || sub === "answer") {
        const id = rest[0] ?? fail(`Usage: tsf tickets ${sub} <id> [--note "<text>"]`);
        const decision = sub === "approve" ? "approved" : sub === "answer" ? "answered" : "needs_work";
        const note = str(flags.note) ?? (rest.slice(1).join(" ") || undefined);
        const res = await api.call<{ ticket: Ticket }>("ticketAnswer", { params: { id }, body: { decision, note } });
        return out(res, () => `${sub === "approve" ? "Approved" : sub === "answer" ? "Answered" : "Sent back"} ${res.ticket.id} (${res.ticket.status}).`);
      }
      if (sub === "merge") {
        const id = rest[0] ?? fail("Usage: tsf tickets merge <id>");
        const res = await api.call<{ status: string; message: string }>("ticketMerge", { params: { id }, timeoutMs: 600_000 });
        return out(res, () => res.message);
      }
      if (sub === "rm" || sub === "delete") {
        const id = rest[0] ?? fail("Usage: tsf tickets rm <id>");
        await api.call("ticketDelete", { params: { id } });
        return console.log(`Deleted ticket ${id}.`);
      }
      return fail(`Unknown tickets command ${sub}.`);
    }
    case "deploy": {
      if (!sub || sub === "status") {
        const st = await api.call<DeployTargetStatus>("deployStatus", { query: flags.probe ? { probe: "1" } : {} });
        return out(st, () =>
          [
            `host       ${st.host} (${st.reachable ? "online" : "offline"}${st.deploying ? ", deploying" : ""})`,
            `pending    ${st.pendingCount} ticket(s)`,
            `deployed   ${st.lastDeployedCommit ? `${st.lastDeployedCommit.slice(0, 9)} (${st.lastDeployedAt ? ago(st.lastDeployedAt) : ""})` : "none"}`,
            ...(st.checkedAt ? [`checked    ${ago(st.checkedAt)}`] : []),
            ...(st.lastError ? [`lastError  ${st.lastError}`] : []),
          ].join("\n"),
        );
      }
      if (sub === "run") {
        const res = await api.call<{ status: string; message: string }>("deployRun", {
          body: { forceRebuild: !!flags.rebuild },
          timeoutMs: 600_000,
        });
        return out(res, () => res.message);
      }
      return fail("Usage: tsf deploy [status [--probe] | run [--rebuild]]");
    }
    case "ui": {
      const command =
        sub === "member" ? { action: "member", id: rest[0] ?? fail("Usage: tsf ui member <id>") } :
        sub === "toast"
          ? { action: "toast", text: rest.join(" ") }
          : sub === "focus"
            ? { action: "focus", id: rest[0] }
            : sub === "unfocus"
              ? { action: "unfocus" }
              : sub === "mode"
                ? { action: "mode", mode: rest[0] }
                : sub === "layout"
                  ? { action: "layout", panels: (rest[0] ?? "list,page,agent").split(",") }
                  : fail("Usage: tsf ui toast <text> | focus <ticket, page or folder id> | unfocus | mode <board|pages> | layout list,page,agent");
      await api.call("ui", { body: command });
      return console.log("Done.");
    }
    default:
      return fail(`Unknown command ${cmd}.\n\n${HELP}`);
  }
}

main().catch((error) => {
  if (error instanceof TsfError && error.code === "offline") fail(`The factory is not running at ${baseUrl}. Start it: just tsf up`);
  if (error instanceof TsfError && error.status === 404 && member && /No member/.test(error.message)) fail(error.message);
  fail(error instanceof Error ? error.message : String(error));
});
