// API errors: { error: { code, message } }. Domain errors (settings, pages, prompts) are the caller's to fix: 400.
import type { ErrorRequestHandler } from "express";
import type { Logger } from "../log.ts";

const STATUS = { invalid: 400, unauthorized: 401, not_found: 404, conflict: 409, unavailable: 503, internal: 500 } as const;
export type ErrorCode = keyof typeof STATUS;

export class ApiFault extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
  get status() {
    return STATUS[this.code];
  }
}

export const invalid = (message: string) => new ApiFault("invalid", message);
export const notFound = (message: string) => new ApiFault("not_found", message);

const CALLER_ERRORS = new Set(["SettingsError", "PageError", "TicketError", "PromptError", "ConversationBusy", "SubagentError", "JobError", "PreferenceError", "TeamError", "AuthError"]);

export function errorMiddleware(log: Logger): ErrorRequestHandler {
  return (error, req, res, _next) => {
    const fault =
      error instanceof ApiFault
        ? error
        : CALLER_ERRORS.has((error as Error)?.name)
          ? new ApiFault("invalid", (error as Error).message)
          : (error as { type?: string })?.type === "entity.parse.failed"
            ? new ApiFault("invalid", "The body is not valid JSON")
            : new ApiFault("internal", "Internal error");
    if (fault.code === "internal") log.error("http.error", { method: req.method, path: req.path, error: String(error?.stack ?? error) });
    if (res.headersSent) return res.end();
    res.status(fault.status).json({ error: { code: fault.code, message: fault.message } });
  };
}
