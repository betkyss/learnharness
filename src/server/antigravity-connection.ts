import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import packageMetadata from "../../package.json" with { type: "json" };
import { AcpClient } from "../agent/antigravity/acp-client.ts";
import { getAntigravityBinary } from "../agent/antigravity/binary.ts";
import { assertAntigravityRuntime } from "../agent/antigravity/installation.ts";
import { externalCliEnv } from "../core/auth-env.ts";
import type { AntigravityCommand, AntigravityStatus } from "../core/contracts/antigravity.ts";
import { emit } from "../core/events.ts";
import type { UserSettings } from "../core/settings.ts";
import { writeSettings } from "../store/settings.ts";
import { antigravityCatalogError, antigravityDiscoveryNeeded, antigravityEnabled, refreshAntigravityCatalog } from "./antigravity-config.ts";
import { antigravityInstallationResponse } from "./antigravity.ts";
import { apiRequestRefusal, subscriptionRequestOrigin } from "./desktop-access.ts";
import { CustomBodyLimitError, readBoundedJson } from "./custom-provider-body.ts";

const HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };

// Next route bundles share the one sign-in for this server's native CLI.
const key = Symbol.for("lh.antigravity.login");
interface Login {
	pending?: AbortController;
	snapshot?: AntigravityStatus;
	failed?: boolean;
}
const root = globalThis as typeof globalThis & { [key]?: Login };
const login: Login = root[key] ??= {};

function cancel(): void {
	login.pending?.abort();
	login.pending = undefined;
	login.snapshot = undefined;
	login.failed = false;
}

/** The section PUT is a fresh app-wide opt-in. Unlike a raw disk record,
 * its input is the already migrated settings plus one validated section. */
export function writeSettingsRecord(record: UserSettings): UserSettings {
	const wasEnabled = antigravityEnabled();
	const stored = writeSettings(record.antigravity?.enabled === true
		? { ...record, antigravitySettingsVersion: 2 } : record);
	const enabled = stored.antigravity?.enabled === true;
	if (wasEnabled !== enabled) {
		cancel();
		if (!enabled) void refreshAntigravityCatalog(); // abort discovery and clear cached offers
		emit("subscriptions-changed", {});
	}
	return stored;
}

/** Keep GET compatible with upstream installation and cold catalog checks.
 * Neither a check nor enabling the provider ever starts authentication. */
async function antigravityConnectionStatus(force = true): Promise<AntigravityStatus> {
	// A five-minute OAuth attempt outlives the short failed-discovery TTL.
	// Poll the attempt, not a series of competing native ACP sessions.
	const status = login.snapshot ?? await refreshAntigravityCatalog({ force });
	if (login.pending) return { ...status, login: "signing_in" };
	if (login.failed && status.catalogError) return { ...status, login: "failed" };
	return status;
}

/** Only native personal OAuth, with no tools, session, prompts, account data,
 * credentials, or authorization URLs exchanged with the browser. */
async function authenticate(binary: string, signal: AbortSignal): Promise<void> {
	const cwd = await mkdtemp(join(tmpdir(), "lh-agy-login-"));
	let client: AcpClient | undefined;
	try {
		signal.throwIfAborted();
		if (!antigravityEnabled() || getAntigravityBinary() !== binary) throw new Error("Installation changed");
		const child = spawn(binary, ["acp", "--stdio", "--include-default-customizations=false", "--sandbox"], {
			cwd, env: { ...externalCliEnv(), AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
			detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
		});
		client = new AcpClient(child, () => false, true);
		const initialized = await client.request<{ authMethods?: { id?: string }[] }>("initialize", {
			protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: packageMetadata.name, version: packageMetadata.version },
		}, { signal, timeoutMs: 90_000 });
		assertAntigravityRuntime(initialized);
		if (!Array.isArray(initialized.authMethods) || !initialized.authMethods.some(method => method?.id === "oauth-personal")) {
			throw new Error("Personal sign-in unavailable");
		}
		if (!antigravityEnabled()) throw new Error("Disabled");
		await client.request("authenticate", { methodId: "oauth-personal" }, { signal, timeoutMs: 5 * 60_000 });
	} finally {
		if (client && !await client.closeAndWait()) throw new Error("Could not confirm Antigravity stopped");
		await rm(cwd, { recursive: true, force: true }).catch(() => {});
	}
}

async function signIn(binary: string, controller: AbortController): Promise<void> {
	try {
		const status = await refreshAntigravityCatalog();
		if (controller.signal.aborted || status.state !== "meets-minimum" || !status.catalogError) return;
		login.snapshot = status;
		await authenticate(binary, controller.signal);
		if (controller.signal.aborted || !antigravityEnabled()) return;
		const refreshed = await refreshAntigravityCatalog({ force: true });
		if (!controller.signal.aborted) login.failed = !refreshed.modelCount;
	} catch {
		if (!controller.signal.aborted) login.failed = true;
	} finally {
		if (login.pending === controller) {
			login.pending = undefined;
			login.snapshot = undefined;
			emit("subscriptions-changed", {});
		}
	}
}

function failure(message: string, status: number): Response {
	return Response.json({ error: message }, { status, headers: HEADERS });
}

function parseCommand(value: unknown): AntigravityCommand | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 1) return;
	if ("op" in value && (value.op === "login" || value.op === "cancel")) return { op: value.op };
}

export async function antigravityControlsResponse(request: Request): Promise<Response> {
	const origin = subscriptionRequestOrigin(request);
	const site = request.headers.get("sec-fetch-site");
	const supplied = request.headers.get("origin");
	if (apiRequestRefusal(request) || !origin || request.headers.get("x-learnharness-antigravity") !== "1"
		|| (site !== null && site !== "same-origin") || (supplied !== null && supplied !== origin)
		|| (request.method !== "GET" && supplied === null)) {
		return failure("Antigravity controls require a same-origin LearnHarness request.", 403);
	}
	if (request.method === "GET") return antigravityInstallationResponse(request, antigravityConnectionStatus);
	if (request.method !== "POST") return failure("Unsupported method.", 405);
	if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return failure("Expected JSON.", 415);
	let command: AntigravityCommand | undefined;
	try {
		command = parseCommand(await readBoundedJson(request, 4096));
	} catch (error) {
		return error instanceof CustomBodyLimitError ? failure("Request too large.", 413) : failure("Invalid JSON.", 400);
	}
	if (!command) return failure("Invalid Antigravity control.", 400);
	if (command.op === "cancel") {
		cancel();
		emit("subscriptions-changed", {});
	} else if (!login.pending) {
		const binary = getAntigravityBinary();
		if (!binary || !antigravityEnabled() || antigravityDiscoveryNeeded() || !antigravityCatalogError()) {
			return failure("Check the Antigravity connection before signing in.", 409);
		}
		login.failed = false;
		login.pending = new AbortController();
		void signIn(binary, login.pending);
		emit("subscriptions-changed", {});
	}
	return Response.json({ login: login.pending ? "signing_in" : null }, { headers: HEADERS });
}
