export const ANTIGRAVITY_PROVIDER = "antigravity";
export const ANTIGRAVITY_API = "antigravity-acp";

/** The CLI owns sign-in on the server. The browser receives only status
 * and consent, never an account, credentials, a URL or CLI diagnostics. */
export interface AntigravityStatus {
	state: "disabled" | "checking" | "connected" | "signing_in" | "cli_missing" | "acp_unsupported" | "auth_required" | "quota" | "incompatible" | "timeout" | "unavailable";
	enabled: boolean;
	allowBackgroundUse: boolean;
	modelCount: number;
}

export interface AntigravitySettings {
	enabled?: boolean;
	allowBackgroundUse?: boolean;
}

export type AntigravityCommand =
	| { op: "connect" | "refresh" | "login" | "cancel" | "disconnect" }
	| { op: "consent"; enabled: boolean };
