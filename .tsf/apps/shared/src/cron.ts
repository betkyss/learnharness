// Cron schedules in plain words. The server validates and computes run times with croner; this only reads the five
// standard fields (minute hour day-of-month month day-of-week) well enough to describe the common shapes.
export const CRON_PRESETS: readonly { label: string; schedule: string }[] = [
  { label: "Every minute", schedule: "* * * * *" },
  { label: "Every 5 minutes", schedule: "*/5 * * * *" },
  { label: "Every 15 minutes", schedule: "*/15 * * * *" },
  { label: "Hourly", schedule: "0 * * * *" },
  { label: "Daily at 9:00", schedule: "0 9 * * *" },
  { label: "Weekdays at 9:00", schedule: "0 9 * * 1-5" },
  { label: "Mondays at 9:00", schedule: "0 9 * * 1" },
];

const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];

const time = (h: string, m: string) => `${Number(h)}:${m.padStart(2, "0")}`;
const num = (s: string) => /^\d+$/.test(s);

export function describeCron(schedule: string): string {
  const parts = schedule.trim().split(/\s+/);
  if (parts.length !== 5) return schedule.trim();
  const [m, h, dom, mon, dow] = parts;
  const any = (s: string) => s === "*";
  const step = (s: string) => s.match(/^\*\/(\d+)$/)?.[1];
  if (any(m) && any(h) && any(dom) && any(mon) && any(dow)) return "Every minute";
  if (step(m) && any(h) && any(dom) && any(mon) && any(dow)) return `Every ${step(m)} minutes`;
  if (num(m) && any(h) && any(dom) && any(mon) && any(dow))
    return m === "0" ? "Every hour" : `Every hour at minute ${Number(m)}`;
  if (num(m) && step(h) && any(dom) && any(mon) && any(dow))
    return `Every ${step(h)} hours${m === "0" ? "" : ` at minute ${Number(m)}`}`;
  if (num(m) && num(h) && any(mon)) {
    const at = time(h, m);
    if (any(dom) && any(dow)) return `Daily at ${at}`;
    if (any(dom) && dow === "1-5") return `Weekdays at ${at}`;
    if (any(dom) && (dow === "0,6" || dow === "6,0")) return `Weekends at ${at}`;
    if (any(dom) && num(dow)) return `${DAYS[Number(dow)] ?? `Day ${dow}`} at ${at}`;
    if (num(dom) && any(dow)) return `Monthly on day ${Number(dom)} at ${at}`;
  }
  return schedule.trim();
}
