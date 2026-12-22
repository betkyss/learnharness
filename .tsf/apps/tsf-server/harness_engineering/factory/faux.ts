// TSF_PROVIDER=faux: a free scripted agent for tests and offline demos. It recognizes a few requests and answers with
// the same tool calls a real model would make; anything else is echoed.
import { call, say, type FauxRule } from "#durable";

const PAGE_HTML = `<div class="stack">
  <div class="grid-3">
    <div class="card stat"><div class="label">Files</div><div class="value">128</div><div class="note">in the codebase</div></div>
    <div class="card stat"><div class="label">Cron jobs</div><div class="value ok">1</div><div class="note">scheduled</div></div>
    <div class="card stat"><div class="label">Spend today</div><div class="value">$0</div><div class="note">faux model</div></div>
  </div>
  <div class="card"><h3>Activity</h3><div class="chart" data-chart='{"type":"bar","labels":["Mon","Tue","Wed","Thu","Fri"],"values":[3,5,2,8,6]}'></div></div>
  <button class="btn btn-primary" data-send="Refresh the hello page">Refresh</button>
</div>`;

export const FAUX_RULES: FauxRule[] = [
  (turn) => {
    if (turn.lastUser.startsWith('{"stage":"locate"') && turn.lastUser.includes("Почему? Тест Pages"))
      return say('{"blocks":[1]}');
    if (turn.lastUser.startsWith('{"stage":"verify"') && turn.lastUser.includes("Почему? Тест Pages"))
      return say('{"checks":[{"group":1,"status":"present","reason":"Промпт требует смены темы.","block":1,"line":1,"quote":"Сразу переходи к новой теме."}]}');
    if (turn.lastUser.startsWith('{"stage":') && turn.lastUser.includes("Почему? Тест Pages"))
      return say(JSON.stringify({ groups: JSON.parse(turn.lastUser).groups }));
    if (turn.lastUser.startsWith("[") && turn.lastUser.includes("Почему? Тест Pages"))
      return say(JSON.stringify({ groups: [{ title: "Пропущен вопрос", ids: JSON.parse(turn.lastUser).map((e: { id: number }) => e.id) }] }));
    if (turn.lastUser.startsWith("{") && turn.lastUser.includes("Почему? Тест Pages")) {
      const { chat, events } = JSON.parse(turn.lastUser);
      const ref = events[0].ref;
      return say(JSON.stringify({ findings: [{ chat, start: ref, evidence: [ref],
        title: "Пропущен вопрос", category: "Вопросы", concept: "Порядок", facts: "Смена темы",
        difficulty: "Остался вопрос", tutor: "Сменил тему", learner: "Уточнил", ending: "Без ответа",
        helped: "Недостаточно данных", hypothesis: "Пропуск", alternatives: "Пауза", improvement: "Ответить",
        test: "Проверить", outcome: events[0].text.includes("уточнение") ? "unchecked" : "unanswered", area: "strategy", impact: "среднее", confidence: "высокая",
        value: "высокая", prolonged: false, methods: [], clarifications: [], repeats: [], requests: [] }] }));
    }
  },
  (turn) => {
    if (turn.lastUser !== "Ask the test upstream questions") return undefined;
    if (turn.results.length) return say(turn.results[0].text);
    return call("kanban_ask_questions", {
      ticket_id: "upstream-sync-test",
      questions: [
        { prompt: "Как показывать легенду?", options: [
          { label: "Оставить поверх холста", origin: "fork" },
          { label: "Показывать по кнопке" },
          { label: "Убрать легенду", origin: "upstream" },
        ] },
        { prompt: "Что ещё сохранить?", multi_select: true, options: [
          { label: "Сплошной фон" }, { label: "Закрытие по фону" },
        ] },
      ],
    });
  },
  (turn) => {
    if (turn.lastUser !== "Test an unsolicited suggestion") return undefined;
    if (turn.results.length) return say(turn.results[0].text);
    return call("jobs_run", { id: "analyze-learning-friction", input: { period: "3w", source: "local", budget: 0 } });
  },
  (turn) => {
    if (turn.lastUser !== "Request the test ticket command") return undefined;
    if (turn.results.length) return say(turn.results[0].text);
    return call("kanban_ask_command", {
      ticket_id: "command-test", directory: "root", purpose: "Проверить рабочий каталог",
      impact: "Показать путь без изменения файлов.", script: "printf 'Проверка\\n'\npwd",
    });
  },
  (turn) => {
    if (!/^# Scheduled Run:/m.test(turn.lastUser)) return undefined;
    return say("Cron run done. Nothing changed.");
  },
  // Level 3: a team message. A member answers the Lead in the same conversation; anyone else's message is only noted,
  // so a faux team never talks in circles.
  (turn) => {
    if (!/^# Team Message:/m.test(turn.lastUser)) return undefined;
    if (turn.results.some((r) => r.name === "team_send")) return say("Answered in the conversation.");
    // "reply-default": answer without naming anyone, so the reply goes back to whoever asked.
    const asked = /`CONVERSATION`: (C-\d+)/.exec(turn.lastUser)?.[1];
    const content = turn.lastUser.split(/^## Message$/m)[1]?.split(/^## Definition Of Done$/m)[0] ?? "";
    if (content.includes("TSF_TEST_REQUEST_ANALYSIS")) {
      if (turn.results.length) return say("Waiting for the engineer.");
      return call("jobs_run", { id: "analyze-learning-friction", input: { period: "3w", source: "local", budget: 0 } });
    }
    if (/reply-default/.test(content) && asked) return call("team_send", { conversation: asked, text: "Faux default reply." });
    const from = /`FROM`: (.+) \(([^)]+)\)/.exec(turn.lastUser);
    const conversation = /`CONVERSATION`: (C-\d+)/.exec(turn.lastUser)?.[1];
    if (from?.[1] !== "Lead" || !conversation || /^# Team Message: Settings for/m.test(turn.lastUser)) return say("Noted.");
    return call("team_send", { conversation, to: [from[2]], text: "Faux answer: done, a one-card page is up." });
  },
  // "ask member-1 and member-2 to <task>": the Lead opens a conversation with them.
  (turn) => {
    const m = /^ask ((?:[a-z0-9-]+(?:,? and |, )?)+) to (.+)$/i.exec(turn.lastUser);
    if (!m) return undefined;
    if (turn.results.some((r) => r.name === "team_send")) return say(`Asked them: ${turn.results.find((r) => r.name === "team_send")!.text.slice(0, 160)}`);
    const to = m[1].split(/,? and |, /).map((x) => x.trim()).filter(Boolean);
    return call("team_send", { to, title: "Faux task", text: m[2] });
  },
  (turn) => {
    const m = /^close (C-\d+)$/i.exec(turn.lastUser);
    if (!m) return undefined;
    if (turn.results.some((r) => r.name === "team_conversations")) return say("Closed it.");
    return call("team_conversations", { action: "close", id: m[1], summary: "Faux summary: both answered." });
  },
  // "decide <kind> in C-3: <question> | A, B, C": the Lead asks the engineer with a decision card.
  (turn) => {
    const m = /^decide (yes-no|choice|multi|amount) in (C-\d+): (.+?)(?: \| (.+))?$/i.exec(turn.lastUser);
    if (!m) return undefined;
    const asked = turn.results.find((r) => r.name === "team_ask");
    if (asked) return say(asked.text.slice(0, 300));
    const options = m[4]?.split(",").map((o) => o.trim());
    const amount = m[1] === "amount" ? { min: 0, max: 100, step: 5, default: 40, unit: "%" } : {};
    return call("team_ask", { conversation: m[2], kind: m[1], question: m[3], text: "Faux context: the numbers say so.", ...(options ? { options } : {}), ...amount });
  },
  // "post in C-3: <text>": continue a conversation, and say what team_send answered.
  (turn) => {
    const m = /^post in (C-\d+): (.+)$/i.exec(turn.lastUser);
    if (!m) return undefined;
    const sent = turn.results.find((r) => r.name === "team_send");
    if (sent) return say(sent.text.slice(0, 300));
    return call("team_send", { conversation: m[1], text: m[2] });
  },
  (turn) => {
    const m = /^put ([a-z0-9-]+) on ([SAB][+-]?|C\+?)$/i.exec(turn.lastUser);
    if (!m) return undefined;
    if (turn.results.some((r) => r.name === "team_settings")) return say(`Done: ${turn.results.find((r) => r.name === "team_settings")!.text.slice(0, 200)}`);
    return call("team_settings", { member: m[1], model: m[2].toUpperCase(), reason: "the engineer wants it cheaper" });
  },
  (turn) => {
    const m = /^status (idle|working|waiting|needs-engineer|done) (.+)$/i.exec(turn.lastUser);
    if (!m) return undefined;
    if (turn.results.some((r) => r.name === "team_status")) return say("Status set.");
    return call("team_status", { state: m[1].toLowerCase(), text: m[2] });
  },
  // A subagent's task: "Sleeper" runs past its time limit, anything else answers at once.
  (turn) => {
    const name = turn.lastUser.match(/^# Task: (.+)$/m)?.[1];
    if (!name) return undefined;
    if (name === "Sleeper" && !turn.results.length) return call("bash", { command: "sleep 4" });
    if (name === "Deep sleeper" && !turn.results.length) return call("bash", { command: "sleep 30" });
    if (/check budget/i.test(turn.lastUser) && !turn.results.length) return call("check_spend", {});
    return say(`Faux answer from ${name}: done.${turn.results.length ? ` ${turn.results[0].text}` : ""}`);
  },
  (turn) => (/^# Time Is Up/m.test(turn.lastUser) ? say("Faux last answer: out of time, here is what I have.") : undefined),
  (turn) => (/^# Subagent Report:/m.test(turn.lastUser) ? say(`Noted the subagent's answer. Still running: ${/STILL_RUNNING`: (.*)/.exec(turn.lastUser)?.[1]}.`) : undefined),
  (turn) => (/^# Job Step:/m.test(turn.lastUser) ? say("Job step done.") : undefined),
  (turn) => (/^# Job Report:/m.test(turn.lastUser) ? say("Reported the job run.") : undefined),
  (turn) => {
    const id = turn.lastUser.match(/^start job (\S+)$/i)?.[1];
    if (!id) return undefined;
    const result = turn.results.find((r) => r.name === "jobs_run");
    if (result) return say(`Started: ${result.text.slice(0, 400)}`);
    return call("jobs_run", { id, wait_seconds: 30 });
  },
  (turn) => {
    if (!/\bsubagent\b/i.test(turn.lastUser)) return undefined;
    if (turn.results.some((r) => r.name === "subagent_run")) return say(`Subagent result: ${turn.results.find((r) => r.name === "subagent_run")!.text.slice(0, 200)}`);
    return call("subagent_run", { name: "Faux researcher", prompt: "Say that the research is done.", model: "C", max_spend: 0.05, max_minutes: 1 });
  },
  (turn) => {
    if (!/\bname yourself\b/i.test(turn.lastUser)) return undefined;
    if (turn.results.some((r) => r.name === "agent_identity")) return say("I am Faux now.");
    return call("agent_identity", { action: "set", name: "Faux" });
  },
  (turn) => {
    const what = turn.lastUser.match(/^remember I like (.+)$/i)?.[1];
    if (!what) return undefined;
    if (turn.results.some((r) => r.name === "create_user_preference")) return say("Saved.");
    return call("create_user_preference", { what, weight: 2 });
  },
  (turn) => {
    if (!/\b(page|dashboard|panel)\b/i.test(turn.lastUser) || /refresh/i.test(turn.lastUser)) return undefined;
    if (turn.results.some((r) => r.name === "pages_create")) return say("Built the Hello page.");
    return call("pages_create", { title: "Hello", html: PAGE_HTML });
  },
  (turn) => {
    if (!/refresh/i.test(turn.lastUser)) return undefined;
    if (turn.results.some((r) => r.name === "pages_update")) return say("Refreshed.");
    return call("pages_update", { id: "hello", edits: [{ find: "$0", replace: "$0.00" }] });
  },
  (turn) => {
    if (!/\b(schedule|cron|every)\b/i.test(turn.lastUser)) return undefined;
    if (turn.results.some((r) => r.name === "tsf_cron")) return say("Scheduled it every 5 minutes.");
    return call("tsf_cron", { action: "create", name: "Faux check", schedule: "*/5 * * * *", prompt: "Say that the faux check ran.", enabled: false });
  },
  (turn) => {
    const theme = turn.lastUser.match(/\btheme (\w+)/i)?.[1];
    if (!theme) return undefined;
    if (turn.results.some((r) => r.name === "tsf_settings")) return say(`Switched the theme to ${theme}.`);
    return call("tsf_settings", { action: "update", theme: theme.toLowerCase() });
  },
  (turn) => {
    const command = turn.lastUser.match(/^run (.+)$/i)?.[1];
    if (!command) return undefined;
    const out = turn.results.find((r) => r.name === "bash");
    if (out) return say(`Ran it: ${out.text.trim().slice(0, 200)}`);
    return call("bash", { command });
  },
];
