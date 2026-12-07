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
  TsfClient,
  TsfError,
  ago,
  clip,
  duration,
  modelLabel,
  newRequestId,
  tierLabel,
  tokens,
  until,
  usd,
  type CronJob,
  type CronStatus,
  type AuthLoginState,
  type AuthState,
  type DeployTargetStatus,
  type ModelProvider,
  type FactoryState,
  type KanbanSettings,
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

const HELP = `tsf: operate this Tiny Software Factory

  status                                 what the agent is doing, model, cron, pages, spend
  health [--wait 30]                     exit 0 once the factory answers
  send "<message>" [--wait 120] [--steer] [--page <id>] [--image a.png,b.png]
                                         message the agent; --wait prints the answer
  watch                                  follow the agent live until Ctrl+C
  transcript                             the active conversation as markdown
  abort | compact | reset                stop the run, compact the context, start a new context
  open [--print]                         open the factory in a browser, signed in
  token                                  print the bearer token (for people, never paste it in chat)

  cron list
  cron add --name <n> --schedule "<cron>" --prompt "<text>" [--id <id>] [--off]
  cron update <id> [--name] [--schedule] [--prompt] [--on|--off]
  cron run <id> [--wait 120] | cron rm <id>

  tickets                                list Kanban tickets
  tickets show <id> | tickets rm <id>
  tickets add --title <t> [--file spec.md | --description "<md>"] [--status queue] [--priority normal]
  tickets update <id> [--title <t>] [--status <s>] [--priority <p>] [--file spec.md | --description "<md>"]
  tickets move <id> <status> | tickets note <id> "<text>"
  tickets approve <id> [--note "<text>"] | tickets reject <id> --note "<text>"
  tickets merge <id>                     merge & deploy an already-approved ticket

  deploy [status [--probe] | run [--rebuild]]
                                         MacBook deploy status or deploy pending tickets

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
                                         (animations: sliding, caret, press, tool-pop, unread, count-up)
  auth | auth status                     connected model providers
  auth login [openai-codex|antigravity] [--device]
                                         sign in to OpenAI Codex or Google Antigravity (pi-antigravity)
  auth refresh [antigravity]             refresh dynamic model catalog from Google Antigravity
  auth logout [openai-codex|antigravity] sign out of an OAuth provider
  tools | tools on <name> | tools off <name>
  extensions | extensions on <name> | extensions off <name>
  prompt | prompt --rendered | prompt set --file SYSTEM_PROMPT.md
  traces [--hours 24] [--source chat|cron|answer|page] [--q text] | traces <run id>
  ui toast "<text>" | ui focus <ticket, page or folder id> | ui unfocus | ui mode <board|pages> | ui layout list,page,agent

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
    device: { type: "boolean" },
    status: { type: "string" },
    priority: { type: "string" },
    description: { type: "string" },
    note: { type: "string" },
    probe: { type: "boolean" },
    rebuild: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

const paths = tsfPaths();
loadEnv(paths);
const baseUrl = (process.env.TSF_URL || `http://127.0.0.1:${port()}`).replace(/\/+$/, "");
const token = readToken(paths.dataDir);
const api = new TsfClient(baseUrl, token);

const out = (value: unknown, text: () => string) => console.log(flags.json ? JSON.stringify(value, null, 2) : text());
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

function stateLine(s: FactoryState): string {
  const a = s.agent;
  const rawModel = a.model.provider === "openrouter" ? a.model.model : `${a.model.provider}:${a.model.model}`;
  const model = s.settings.models.showAsTiers ? tierLabel(a.model.grade) : rawModel;
  const status = a.status === "idle" ? "idle" : `${a.status}${a.activity ? `: ${a.activity}` : ""}`;
  const lines = [
    `${s.name}  ${status}${a.queued ? `, ${a.queued} queued` : ""}`,
    `model      ${model}, thinking ${a.thinking}, context ${tokens(a.context.tokens)} of ${tokens(a.context.window)}`,
    `workspace  ${a.cwd}`,
    `spend      ${usd(s.spend.today)} today, ${usd(s.spend.total)} all time`,
    `tickets    ${s.tickets.length ? s.tickets.map((t) => `${t.id} [${t.status}]`).join(", ") : "none"}`,
    `macbook    ${s.deployTarget.host} (${s.deployTarget.reachable ? "online" : "offline"}, ${s.deployTarget.pendingCount} pending${s.deployTarget.lastDeployedCommit ? `, deployed ${s.deployTarget.lastDeployedCommit.slice(0, 7)}` : ""})`,
    `pages      ${s.pages.map((p) => p.id).join(", ") || "none"}${s.folders.length ? ` in ${s.folders.length} ${s.folders.length === 1 ? "folder" : "folders"}` : ""}`,
    `cron       ${s.cron.map((j) => `${j.id} (${j.enabled ? `next ${until(j.nextRun)}` : "off"})`).join(", ") || "none"}`,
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
    else if (key.startsWith("kanban.")) {
      const k = key.slice(7).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()) as keyof KanbanSettings;
      const val = k === "pushOnMerge" ? v !== "off" && v !== "false" : k === "probeIntervalSec" ? Number(v) : v;
      patch.kanban = { ...patch.kanban, [k]: val };
    }
    else fail(`Unknown setting ${key}. Use theme, name, workspace, model, thinking, when-busy, tiers, thinking-display, compaction, hotkey.<action>, animations.<name>, animations.bar-pulse or kanban.<field>.`);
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
      const s = await api.call<FactoryState>("state");
      return out(s, () => stateLine(s));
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
      const result = await api.call<SendResult>("send", {
        body: { content, mode: flags.steer ? "steer" : undefined, pageId: str(flags.page), images: images.length ? images : undefined, requestId: newRequestId(), waitMs },
        timeoutMs: waitMs + 30_000,
      });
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
      const res = await fetch(`${baseUrl}/v1/agent/transcript?format=markdown`, { headers: { authorization: `Bearer ${token}` } });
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
        return out(jobs, () =>
          jobs.length
            ? jobs
                .map((j) => `${j.id}  ${j.enabled ? "on " : "off"}  ${j.schedule}  (${j.description}${j.enabled ? `, next ${until(j.nextRun)}` : ""})\n    ${clip(j.prompt, 160)}`)
                .join("\n")
            : "No cron jobs.",
        );
      }
      const id = rest[0];
      if (sub === "add") {
        const job = await api.call<CronJob>("cronCreate", {
          body: { id: str(flags.id), name: str(flags.name), schedule: str(flags.schedule), prompt: str(flags.prompt), enabled: !flags.off },
        });
        return out(job, () => `Created ${job.id}: ${job.schedule}, ${job.enabled ? "on" : "off"}.`);
      }
      if (!id) fail(`Usage: tsf cron ${sub} <id>`);
      if (sub === "update") {
        const job = await api.call<CronJob>("cronUpdate", {
          params: { id },
          body: { name: str(flags.name), schedule: str(flags.schedule), prompt: str(flags.prompt), enabled: flags.on ? true : flags.off ? false : undefined },
        });
        return out(job, () => `Updated ${job.id}: ${job.schedule}, ${job.enabled ? "on" : "off"}.`);
      }
      if (sub === "run") {
        const waitMs = flags.wait !== undefined ? Math.round(Number(flags.wait || 120) * 1000) : 0;
        const r = await api.call<Partial<SendResult> & { submissionId: number }>("cronRun", { params: { id }, body: { waitMs }, timeoutMs: waitMs + 30_000 });
        return out(r, () =>
          r.status === "done"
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
      const txt = () => (flags.file ? readFileSync(String(flags.file), "utf8") : str(flags.text));
      if (!sub || sub === "list") {
        const snippets = await api.call<Snippet[]>("snippetList");
        return out(snippets, () => snippets.map((s) => `${s.id}  ${s.enabled ? "on " : "off"}  ${s.title}\n    ${clip(s.text.replace(/\s+/g, " "), 140)}`).join("\n") || "No snippets.");
      }
      if (sub === "add") {
        const s = await api.call<Snippet>("snippetCreate", { body: { title: str(flags.title), text: txt(), enabled: !flags.off } });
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
          body: { title: str(flags.title), text: txt(), enabled: flags.on ? true : flags.off ? false : undefined },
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
            .map((p) => `${p.id.padEnd(14)} ${p.configured ? `connected (${p.source ?? p.authType})` : "not connected"}`)
            .join("\n"),
        );
      }
      const provider = (rest[0] ?? (sub === "refresh" ? "antigravity" : "openai-codex")) as ModelProvider;
      if (sub === "login") return authLogin(provider, !!flags.device);
      if (sub === "refresh") {
        const auth = await api.call<AuthState>("authRefresh", { params: { provider }, timeoutMs: 30_000 });
        return out(auth, () => {
          const models = auth.providers.find((p) => p.id === provider)?.models ?? [];
          return `Refreshed ${provider} models (${models.length}): ${models.map((m) => m.id).join(", ")}`;
        });
      }
      if (sub === "logout") {
        const auth = await api.call<AuthState>("authLogout", { params: { provider } });
        return out(auth, () => `Signed out of ${provider}.`);
      }
      return fail(
        `Unknown auth command ${sub}. Use: tsf auth [status | login [openai-codex|antigravity] [--device] | refresh [antigravity] | logout [openai-codex|antigravity]]`,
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
            ...(t.gate ? [`gate: ${t.gate.status} (${t.gate.commit.slice(0, 9)}) ${t.gate.question}${t.gate.note ? ` — ${t.gate.note}` : ""}`] : []),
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
      if (sub === "approve" || sub === "reject") {
        const id = rest[0] ?? fail(`Usage: tsf tickets ${sub} <id> [--note "<text>"]`);
        const decision = sub === "approve" ? "approved" : "needs_work";
        const note = str(flags.note) ?? (rest.slice(1).join(" ") || undefined);
        const res = await api.call<{ ticket: Ticket }>("ticketAnswer", { params: { id }, body: { decision, note } });
        return out(res, () => `${sub === "approve" ? "Approved" : "Sent back"} ${res.ticket.id}.`);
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
  fail(error instanceof Error ? error.message : String(error));
});
