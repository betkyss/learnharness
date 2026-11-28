const messages = {
	cli_missing: "Antigravity CLI was not found on the LearnHarness server.",
	acp_unsupported: "Update Antigravity CLI on the LearnHarness server to a version that supports ACP.",
	auth_required: "Sign in to Antigravity CLI with a personal Google account on the LearnHarness server.",
	quota: "Antigravity has reached the account usage limit. Check the account quota and try again later.",
	incompatible: "Antigravity CLI could not apply the required LearnHarness session configuration.",
	timeout: "The Antigravity CLI request timed out.",
	aborted: "The Antigravity CLI request was cancelled.",
	unavailable: "Antigravity CLI could not complete the request. Check the connection and try again.",
} as const;

export type AntigravityErrorCode = keyof typeof messages;
const codeKey = Symbol.for("lh.antigravity.failure-code");

// A parked ACP session can resume in another Next bundle. A shared symbol
// preserves the code across module instances without persisting it in chat JSON.
export function antigravityErrorCode(value: unknown): AntigravityErrorCode | undefined {
	if (!value || typeof value !== "object") return undefined;
	const code: unknown = Reflect.get(value, codeKey);
	return typeof code === "string" && Object.hasOwn(messages, code) ? code as AntigravityErrorCode : undefined;
}

export function markAntigravityError(target: object, code: AntigravityErrorCode): void {
	Object.defineProperty(target, codeKey, { value: code });
}

export class AntigravityError extends Error {
	constructor(readonly code: AntigravityErrorCode) {
		super(messages[code]);
		this.name = "AntigravityError";
		markAntigravityError(this, code);
	}
}

export function interrupted(signal: AbortSignal): AntigravityError {
	return new AntigravityError(signal.reason instanceof Error && signal.reason.name === "TimeoutError" ? "timeout" : "aborted");
}

// RPC error data and stderr can contain URLs, local paths and account details. Only
// return the app's typed messages to HTTP/stream consumers.
export function cliError(code: unknown, message: unknown): AntigravityError {
	const detail = typeof message === "string" ? message : "";
	// A lost-login signal retires a persisted consent lease. Only a typed
	// authentication failure has that authority, never arbitrary diagnostic text.
	if (code === -32000 || code === 401) return new AntigravityError("auth_required");
	if (code === 429 || /resource_exhausted|quota|rate limit|\b429\b/i.test(detail)) return new AntigravityError("quota");
	if (code === -32601) return new AntigravityError("acp_unsupported");
	if (code === -32602) return new AntigravityError("incompatible");
	return new AntigravityError("unavailable");
}
