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
    if (!/^# Scheduled Run:/m.test(turn.lastUser)) return undefined;
    return say("Cron run done. Nothing changed.");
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
    const result = turn.results.find((r) => r.name === "bash");
    if (result) return say(`Ran it: ${result.text.trim().slice(0, 200)}`);
    return call("bash", { command });
  },
];
