// Small formatters for the browser and the CLI. UI rule: no pipes or dots as separators; spacing and labels do that work.
export const tokens = (n: number): string =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`
    : n >= 1000
      ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, "")}k`
      : String(Math.round(n));

export function usd(amount: number | undefined): string {
  const n = amount ?? 0;
  if (n === 0) return "$0";
  // A classifier call or a tool summary costs a few millionths of a dollar: show it, not "$0.0000".
  if (n < 0.000001) return "<$0.000001";
  if (n < 0.0001) return `$${n.toPrecision(2)}`;
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 100) return `$${n.toFixed(2)}`;
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

export function duration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m}m ${Math.round((ms % 60_000) / 1000)}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function ago(at: number | undefined, now = Date.now()): string {
  if (!at) return "";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86_400)}d ago`;
}

/** "in 4m", "in 2h", for the next cron run. */
export function until(at: number | undefined, now = Date.now()): string {
  if (!at) return "";
  const s = Math.max(0, Math.round((at - now) / 1000));
  if (s < 60) return `in ${s}s`;
  if (s < 3600) return `in ${Math.round(s / 60)}m`;
  if (s < 86_400) return `in ${Math.round(s / 3600)}h`;
  return `in ${Math.round(s / 86_400)}d`;
}

export const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** A kebab-case id from a title: "Daily Brief!" becomes "daily-brief". */
export const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

/** One line of plain text from markdown: no emphasis, code ticks, headings, links or line breaks. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|\*|`)/g, "")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

const ISO_DATE = /\b(20\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?:[T ](\d\d):(\d\d)(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?\b/g;

/** Calendar dates in machine text (tool results, query rows, step notes) as relative times, for display only: a day
 * becomes "yesterday" or "9 days ago" (UTC days, as the data stores them), a moment becomes "3h ago". */
export function relativeDates(text: string, now = Date.now()): string {
  return text.replace(ISO_DATE, (match, y: string, m: string, d: string, hh?: string) => {
    if (hh !== undefined) {
      const at = Date.parse(match.replace(" ", "T"));
      return Number.isNaN(at) ? match : at > now ? until(at, now) : ago(at, now);
    }
    const n = new Date(now);
    const days = Math.round((Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()) - Date.UTC(+y, +m - 1, +d)) / 86_400_000);
    return days === 0 ? "today" : days === 1 ? "yesterday" : days > 1 ? `${days} days ago` : days === -1 ? "tomorrow" : `in ${-days} days`;
  });
}
