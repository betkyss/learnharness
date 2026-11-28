import type { Api, Model } from "@earendil-works/pi-ai";
import type { AntigravityCommand, AntigravitySettings, AntigravityStatus } from "../core/contracts/antigravity.ts";
import { CURRENT_SETTINGS_VERSION } from "../core/settings.ts";
import { emit } from "../core/events.ts";
import { notifyAntigravityConnectionChange } from "../agent/antigravity-admission.ts";
import { antigravityErrorCode } from "../agent/antigravity/errors.ts";
import { settingsStore } from "../store/settings.ts";
import { apiRequestRefusal, subscriptionRequestOrigin } from "./desktop-access.ts";
import { CustomBodyLimitError, readBoundedJson } from "./custom-provider-body.ts";

const HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const CATALOG_TTL_MS = 60_000;
type ConnectionState = AntigravityStatus["state"];

// Next route bundles share the connection and any in-flight ACP operation.
const key = Symbol.for("lh.antigravity.connection");
interface Connection {
	state: ConnectionState;
	models: Model<Api>[];
	checkedAt: number;
	refresh?: { controller: AbortController; task: Promise<void> };
	login?: AbortController;
	pendingConsentReset?: boolean;
}
const root = globalThis as typeof globalThis & { [key]?: Connection };
const connection: Connection = root[key] ??= { state: "disabled", models: [], checkedAt: 0 };

function preferences(): AntigravitySettings {
	return settingsStore.readSettings()?.antigravity ?? {};
}

function save(preferences: AntigravitySettings): void {
	const record = settingsStore.readSettings() ?? { version: CURRENT_SETTINGS_VERSION };
	settingsStore.writeSettings({ ...record, antigravity: preferences });
}

function changed(replaced = false): void {
	notifyAntigravityConnectionChange(replaced);
	emit("subscriptions-changed", {});
}

function reset(state: ConnectionState, replaced = true): void {
	connection.refresh?.controller.abort();
	connection.refresh = undefined;
	connection.login?.abort();
	connection.login = undefined;
	connection.checkedAt = 0;
	connection.models = [];
	connection.state = state;
	connection.pendingConsentReset = false;
	changed(replaced);
}

export function antigravityModels(): Model<Api>[] {
	return preferences().enabled === true ? connection.models : [];
}

export function antigravityConnected(): boolean {
	return connection.state === "connected" && preferences().enabled === true;
}

export function antigravityBackgroundAllowed(): boolean {
	const prefs = preferences();
	return connection.state === "connected" && prefs.enabled === true && prefs.allowBackgroundUse === true;
}

function status(): AntigravityStatus {
	const prefs = preferences();
	const enabled = prefs.enabled === true;
	return {
		enabled, state: enabled ? connection.state : "disabled",
		modelCount: enabled ? connection.models.length : 0,
		allowBackgroundUse: enabled && !connection.pendingConsentReset && prefs.allowBackgroundUse === true,
	};
}

function failureState(error: unknown): ConnectionState {
	const code = antigravityErrorCode(error);
	return code && code !== "aborted" ? code : "unavailable";
}

function clearBackgroundConsent(prefs: AntigravitySettings): boolean {
	if (connection.pendingConsentReset || prefs.allowBackgroundUse) {
		connection.pendingConsentReset = true;
		try {
			if (prefs.allowBackgroundUse) save({ enabled: true, allowBackgroundUse: false });
			connection.pendingConsentReset = false;
		} catch {
			return false;
		}
	}
	return true;
}

export function antigravityAuthRequired(): void {
	connection.refresh?.controller.abort();
	connection.refresh = undefined;
	connection.models = [];
	connection.checkedAt = Date.now();
	connection.state = clearBackgroundConsent(preferences()) ? "auth_required" : "unavailable";
	changed(true);
}

async function discover(signal: AbortSignal): Promise<void> {
	let models: Model<Api>[] = [];
	let next: ConnectionState;
	try {
		const { discoverAntigravity } = await import("../agent/antigravity/index.ts");
		models = await discoverAntigravity(signal);
		next = models.length ? "connected" : "incompatible";
	} catch (error) {
		next = failureState(error);
	}
	const prefs = preferences();
	if (signal.aborted || !prefs.enabled) return;
	const authLost = next === "auth_required" && connection.state !== "auth_required" && !connection.pendingConsentReset;
	// A later personal login must not inherit the previous session's grant.
	// Keep this connection unavailable until the revocation reaches disk.
	if ((next === "auth_required" || connection.pendingConsentReset) && !clearBackgroundConsent(prefs)) {
		next = "unavailable";
		models = [];
	}
	const different = next !== connection.state || JSON.stringify(models) !== JSON.stringify(connection.models);
	connection.models = models;
	connection.state = next;
	connection.checkedAt = Date.now();
	if (different || authLost) changed(authLost);
}

export async function refreshAntigravityConnection(force = false): Promise<void> {
	if (preferences().enabled !== true) {
		if (connection.state !== "disabled") reset("disabled");
		return;
	}
	if (connection.state === "signing_in") return;
	if (connection.refresh) return connection.refresh.task;
	if (!force && Date.now() - connection.checkedAt < CATALOG_TTL_MS) return;
	const controller = new AbortController();
	const task = discover(controller.signal).finally(() => {
		if (connection.refresh?.controller === controller) connection.refresh = undefined;
	});
	connection.refresh = { controller, task };
	return task;
}

export function initialAntigravityDiscovery(): Promise<void> | undefined {
	if (connection.checkedAt === 0) return connection.refresh?.task;
}

async function signIn(controller: AbortController): Promise<void> {
	try {
		const { authenticateAntigravity } = await import("../agent/antigravity/index.ts");
		await authenticateAntigravity(controller.signal);
		if (controller.signal.aborted || !preferences().enabled) return;
		connection.login = undefined;
		connection.state = "checking";
		connection.checkedAt = 0;
		changed(true);
		await refreshAntigravityConnection(true);
	} catch (error) {
		if (controller.signal.aborted || !preferences().enabled) return;
		connection.login = undefined;
		connection.state = failureState(error);
		connection.checkedAt = Date.now();
		changed();
	}
}

function failure(message: string, status: number): Response {
	return Response.json({ error: message }, { status, headers: HEADERS });
}

function parseCommand(value: unknown): AntigravityCommand | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return;
	const fields = value as Record<string, unknown>;
	const count = Object.keys(fields).length;
	if (fields.op === "consent") {
		if (count === 2 && typeof fields.enabled === "boolean") return { op: "consent", enabled: fields.enabled };
	} else if (count === 1) {
		switch (fields.op) {
			case "connect": case "refresh": case "login": case "cancel": case "disconnect": return { op: fields.op };
		}
	}
}

async function control(command: AntigravityCommand): Promise<Response | undefined> {
	const prefs = preferences();
	switch (command.op) {
		case "connect":
			if (!prefs.enabled) {
				save({ enabled: true, allowBackgroundUse: false });
				reset("checking");
			}
			await refreshAntigravityConnection(true);
			break;
		case "refresh":
			if (!prefs.enabled) return failure("Connect Antigravity first.", 409);
			await refreshAntigravityConnection(true);
			break;
		case "login": {
			if (prefs.enabled && connection.state === "signing_in") break;
			if (!prefs.enabled || connection.state !== "auth_required") return failure("Check the Antigravity connection before signing in.", 409);
			reset("signing_in", false);
			const controller = new AbortController();
			connection.login = controller;
			void signIn(controller);
			break;
		}
		case "cancel":
			if (connection.login) {
				reset("auth_required", false);
				connection.checkedAt = Date.now();
			}
			break;
		case "consent":
			if (!prefs.enabled || (command.enabled && connection.state !== "connected")) return failure("Connect Antigravity before allowing background use.", 409);
			if (command.enabled !== (prefs.allowBackgroundUse === true)) {
				save({ enabled: true, allowBackgroundUse: command.enabled });
				changed();
			}
			break;
		case "disconnect":
			if (prefs.enabled) save({ enabled: false });
			if (prefs.enabled || connection.state !== "disabled") reset("disabled");
			break;
	}
}

export async function antigravityControlsResponse(request: Request): Promise<Response> {
	const origin = subscriptionRequestOrigin(request);
	const supplied = request.headers.get("origin");
	const site = request.headers.get("sec-fetch-site");
	if (apiRequestRefusal(request) || !origin || request.headers.get("x-learnharness-antigravity") !== "1"
		|| (site !== null && site !== "same-origin")
		|| (supplied !== null && supplied !== origin) || (request.method !== "GET" && supplied === null)) {
		return failure("Antigravity controls require a same-origin LearnHarness request.", 403);
	}
	let command: AntigravityCommand | undefined;
	if (request.method === "POST") {
		if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return failure("Expected JSON.", 415);
		try {
			command = parseCommand(await readBoundedJson(request, 4096));
			if (!command) return failure("Invalid Antigravity control.", 400);
		} catch (error) {
			return error instanceof CustomBodyLimitError ? failure("Request too large.", 413) : failure("Invalid JSON.", 400);
		}
	} else if (request.method !== "GET") return failure("Unsupported method.", 405);
	try {
		if (command) {
			const rejected = await control(command);
			if (rejected) return rejected;
		} else await refreshAntigravityConnection();
		return Response.json(status(), { headers: HEADERS });
	} catch {
		return failure("Could not update the Antigravity connection. Check the server and retry.", 500);
	}
}
