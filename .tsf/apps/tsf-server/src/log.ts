// One line per event on stdout: time, level, event, fields. `just tsf up` sends it to .data/logs/server.log.
import type { LoggerLike } from "#durable";

export type Logger = LoggerLike;

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;

export function createLogger(min: keyof typeof LEVELS = (process.env.TSF_LOG as keyof typeof LEVELS) || "info"): Logger {
  const threshold = LEVELS[min] ?? LEVELS.info;
  const line = (level: keyof typeof LEVELS) => (event: string, fields: Record<string, unknown> = {}) => {
    if (LEVELS[level] < threshold) return;
    const rest = Object.keys(fields).length ? ` ${JSON.stringify(fields)}` : "";
    const out = `${new Date().toISOString()} ${level.padEnd(5)} ${event}${rest}`;
    if (level === "error" || level === "warn") console.error(out);
    else console.log(out);
  };
  return { debug: line("debug"), info: line("info"), warn: line("warn"), error: line("error") };
}
