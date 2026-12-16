import { sourceName } from "@tsf/shared";
import type { FactoryDeps } from "../factory/deps.ts";
import { TicketError } from "../factory/tickets.ts";
import { groupKey, groupLink } from "./catalogue.ts";
import { levelOf, levels, reasons } from "./severity.ts";
import { labels } from "./report.ts";
import type { EpisodeDetail } from "./cards.ts";

// Only server-generated links are markup. Lesson titles and model prose are data.
const plain = (s: string) => s.replace(/\s+/g, " ").trim().replace(/[\\`*_[\]<>#!~|]/g, "\\$&");

export function createLearningTicket(factory: Pick<FactoryDeps, "learning" | "tickets">, report: number, run: number, group: string) {
  const view = factory.learning.view(report);
  const g = view?.groups.find(p => p.id === group);
  if (!g || view?.run !== run) throw new TicketError("Открой обновлённый отчёт.");
  if (g.excluded) throw new TicketError("Актуальность проблемы не подтверждена.");
  if (g.archived) throw new TicketError("Сначала верни группу из архива.");
  if (g.review) throw new TicketError("Проверь связь проблемы с прежним тикетом.");
  const key = groupKey(report, g.binding);
  const existing = factory.tickets.episode(key);
  if (existing) return existing;

  // Snapshot the whole group, independent of filters, future regrouping and the editable spec.
  // Store overlapping turns once, retaining source order and the evidence boundary per episode.
  const turns: (Omit<EpisodeDetail["quotes"][number], "at"> & { ref: number })[] = [];
  const seen = new Map<string, number>();
  const excluded = new Set(view.groups.flatMap(p => p.excluded ? p.episodes.map(e => e.id) : []));
  const episodes = [...g.episodes, ...g.related.filter(e => !excluded.has(e.id))].map(({ id }, index) => {
    const e = factory.learning.episode(report, id);
    if (!e) throw new TicketError("Не найден эпизод отчёта. Тикет не создан.");
    const { quotes, nearby, ...detail } = e;
    const refs = [...quotes, ...nearby].sort((a,b) => a.at - b.at).map(q => {
      const identity = JSON.stringify([e.lesson, q]);
      const { author, kind, text, partial } = q;
      if (!seen.has(identity)) seen.set(identity, turns.push({ ref: turns.length + 1, author, kind, text, partial }));
      return { ref: seen.get(identity), evidence: quotes.includes(q) };
    });
    return { id, related: index >= g.episodes.length, ...detail, refs };
  });
  const severity = levels[levelOf(g.severity)].label;
  const context = JSON.stringify({
    report, run, group: g.id, problem: g.title, behavior: g.behavior, effect: g.effect, severity,
    reason: g.severity?.episode ? reasons[g.severity.reason].text : undefined,
    evidence: g.severity?.episode, proof:g.proof, episodes, turns,
  });
  const lines = [
    "Исправь ошибку LearnHarness и проверь исправление на эпизодах из отчёта.",
    "**Проблема** — " + plain(g.title), plain(g.behavior), plain(g.effect),
    "Критичность — " + severity + ". [Отчёт №" + report + "](#" + groupLink(report, g.binding) + "). Источник — " + sourceName(episodes[0].source),
    ...(g.proof ? [`Подтверждение в \`${g.proof.path}:${g.proof.line}\` — ${plain(g.proof.reason)}`] : []),
    "Если нужно моё решение, предложи варианты в «Запросе к человеку».",
  ];
  for (const related of [false, true]) {
    const items = episodes.filter(e => e.related === related);
    if (!items.length) continue;
    lines.push("### " + (related ? "Связанные эпизоды для контекста" : "Основные эпизоды") + " (" + items.length + ")");
    lines.push(items.map(e => "- [" + plain(e.lesson) + " — " + plain(e.title) + "](#learning-friction-" +
      report + "-e-" + e.id + ") — " + labels[e.outcome]).join("\n"));
  }
  return factory.tickets.createReportTicket(key, g.title, lines.join("\n\n"), context);
}
