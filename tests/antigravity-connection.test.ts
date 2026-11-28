import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs, { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

// Set both locations before importing any server modules. No test uses the
// installed CLI, the real settings file or an account on the test machine.
const dir = mkdtempSync(path.join(tmpdir(), "lh-antigravity-connection-"));
const settingsFile = path.join(dir, "settings.json");
const binary = path.join(dir, "agy-fixture.mjs");
copyFileSync(fileURLToPath(new URL("./fixtures/antigravity-acp.mjs", import.meta.url)), binary);
chmodSync(binary, 0o700);
process.env.LH_DATA_DIR = dir;
process.env.LH_AUTH_FILE = path.join(dir, "auth.json");
process.env.LH_ANTIGRAVITY_BIN = path.join(dir, "absent-agy");
after(() => rmSync(dir, { recursive: true, force: true }));

const origin = "https://192.0.2.67:8443";
function request(command?: unknown, headers: Record<string, string> = {}) {
	return new Request(`${origin}/api/antigravity`, command === undefined
		? { headers: { "x-learnharness-antigravity": "1", ...headers } }
		: { method: "POST", headers: { "x-learnharness-antigravity": "1", origin, "content-type": "application/json", ...headers }, body: JSON.stringify(command) });
}

beforeEach(async () => {
	const { antigravityControlsResponse } = await import("../src/server/antigravity-connection.ts");
	await antigravityControlsResponse(request({ op: "disconnect" }));
	process.env.LH_ANTIGRAVITY_BIN = path.join(dir, "absent-agy");
	writeFileSync(binary + ".json", "{}");
	writeFileSync(settingsFile, JSON.stringify({ version: 1, general: { autoUpdate: false } }));
});

test("Providers opens on an existing installation with Antigravity and background use off", async () => {
	const { antigravityControlsResponse, antigravityModels, antigravityConnected, antigravityBackgroundAllowed } = await import("../src/server/antigravity-connection.ts");
	const response = await antigravityControlsResponse(request());
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), { state: "disabled", enabled: false, allowBackgroundUse: false, modelCount: 0 });
	assert.deepEqual(antigravityModels(), []);
	assert.equal(antigravityConnected(), false);
	assert.equal(antigravityBackgroundAllowed(), false);
});

test("consent is explicit, durable and revocable without changing identity; disconnect revokes access and clears consent", async t => {
	process.env.LH_ANTIGRAVITY_BIN = binary;
	const { antigravityControlsResponse, antigravityBackgroundAllowed, antigravityModels } = await import("../src/server/antigravity-connection.ts");
	const { antigravityScope } = await import("../src/agent/antigravity-admission.ts");
	const { subscribe } = await import("../src/core/events.ts");
	const events: unknown[] = [];
	t.after(subscribe(event => events.push(event)));
	const op = (value: unknown) => antigravityControlsResponse(request(value));
	const epoch = () => antigravityScope("gemini-fixture-pro").epoch;

	assert.equal((await op({ op: "consent", enabled: true })).status, 409);
	const before = epoch();
	await op({ op: "connect" });
	const connected = epoch();
	assert.ok(connected > before);
	assert.equal(antigravityBackgroundAllowed(), false);
	const grant = await op({ op: "consent", enabled: true });
	assert.equal((await grant.json()).allowBackgroundUse, true);
	assert.equal(antigravityBackgroundAllowed(), true);
	assert.equal(JSON.parse(readFileSync(settingsFile, "utf8")).antigravity.allowBackgroundUse, true);
	await op({ op: "refresh" });
	assert.equal(epoch(), connected);
	await op({ op: "consent", enabled: false });
	assert.equal(antigravityBackgroundAllowed(), false);
	await op({ op: "consent", enabled: true });
	await op({ op: "disconnect" });
	assert.deepEqual(antigravityModels(), []);
	assert.ok(epoch() > connected);
	assert.equal(antigravityBackgroundAllowed(), false);
	assert.equal((await (await op({ op: "connect" })).json()).allowBackgroundUse, false);
	assert.ok(events.length > 0);
	for (const event of events) assert.deepEqual(event, { type: "subscriptions-changed" });
});

test("connection controls require same-origin browser intent before starting the CLI or writing consent", async () => {
	const { antigravityControlsResponse } = await import("../src/server/antigravity-connection.ts");
	const urls = [
		request(undefined, { "x-learnharness-antigravity": "" }),
		request(undefined, { "sec-fetch-site": "cross-site" }),
		request({ op: "connect" }, { origin: "" }),
		request({ op: "connect" }, { origin: "https://foreign.invalid", "x-forwarded-host": "foreign.invalid" }),
		request({ op: "login" }, { "sec-fetch-site": "same-site" }),
		request({ op: "consent", enabled: true }, { "x-learnharness-antigravity": "0" }),
		request({ op: "disconnect" }, { host: "foreign.invalid" }),
	];
	for (const req of urls) {
		const response = await antigravityControlsResponse(req);
		assert.equal(response.status, 403);
		assert.equal(response.headers.get("access-control-allow-origin"), null);
	}
	assert.equal((await (await antigravityControlsResponse(request())).json()).enabled, false);
});

test("invalid controls reject secrets, malformed consent and oversized JSON without enabling the connection", async () => {
	const { antigravityControlsResponse } = await import("../src/server/antigravity-connection.ts");
	for (const [req, code] of [
		[request({ op: "connect" }, { "content-type": "text/plain" }), 415],
		[request({ op: "consent", enabled: "true" }), 400],
		[request({ op: "connect", token: "private-value" }), 400],
		[request({ op: "login", method: "gemini-api-key" }), 400],
		[request({ op: "connect", data: "x".repeat(20_000) }), 413],
	] as const) {
		const response = await antigravityControlsResponse(req);
		assert.equal(response.status, code);
		assert.doesNotMatch(await response.text(), /private-value/);
	}
	assert.equal((await (await antigravityControlsResponse(request())).json()).enabled, false);
});

test("the nonsecret settings record exposes only verified boolean Antigravity preferences", async () => {
	const { sanitizeUserSettings } = await import("../src/core/settings.ts");
	const invalid = { enabled: "true", allowBackgroundUse: true, profile: { email: "private@example.invalid" }, token: "private" };
	assert.deepEqual(sanitizeUserSettings({ antigravity: invalid })?.antigravity, {});
	assert.deepEqual(sanitizeUserSettings({ antigravity: null })?.antigravity, {});
	assert.deepEqual(sanitizeUserSettings({ antigravity: { ...invalid, enabled: true } })?.antigravity, { enabled: true, allowBackgroundUse: true });
	assert.deepEqual(sanitizeUserSettings({ antigravity: { enabled: false, allowBackgroundUse: true } })?.antigravity, { enabled: false });
});

test("Connect reports a missing CLI and Check again publishes the models after it is installed", async () => {
	const { antigravityControlsResponse, antigravityModels, antigravityConnected } = await import("../src/server/antigravity-connection.ts");
	const missing = await antigravityControlsResponse(request({ op: "connect" }));
	assert.equal(missing.status, 200);
	assert.deepEqual(await missing.json(), { enabled: true, allowBackgroundUse: false, modelCount: 0, state: "cli_missing" });
	assert.equal(antigravityConnected(), false);

	process.env.LH_ANTIGRAVITY_BIN = binary;
	const available = await antigravityControlsResponse(request({ op: "refresh" }));
	assert.equal(available.status, 200);
	assert.deepEqual(await available.json(), { enabled: true, allowBackgroundUse: false, modelCount: 3, state: "connected" });
	assert.deepEqual(antigravityModels().map(model => [model.provider, model.id]).sort(), [
		["antigravity", "gemini-fixture-fixed"], ["antigravity", "gemini-fixture-flash"], ["antigravity", "gemini-fixture-pro"],
	]);
	const prefs = JSON.parse(readFileSync(settingsFile, "utf8"));
	assert.deepEqual(prefs.antigravity, { enabled: true, allowBackgroundUse: false });
	assert.deepEqual(prefs.general, { autoUpdate: false });
});

async function until(condition: () => Promise<boolean> | boolean) {
	const deadline = Date.now() + 20_000;
	while (!await condition()) {
		assert.ok(Date.now() < deadline, "timed out waiting for the test CLI");
		await delay(20);
	}
}

test("only an explicit login opens personal Google sign-in on the server; completion publishes its verified catalog", async () => {
	process.env.LH_ANTIGRAVITY_BIN = binary;
	const loginMarker = path.join(dir, "signed-in");
	const authLog = path.join(dir, "personal-login.log");
	writeFileSync(binary + ".json", JSON.stringify({ authRequired: true, loginMarker, authLog, loginDelayMs: 100 }));
	const { antigravityControlsResponse } = await import("../src/server/antigravity-connection.ts");
	const op = (command?: unknown) => antigravityControlsResponse(request(command));
	assert.equal((await op({ op: "login" })).status, 409);
	const signedOut = { enabled: true, allowBackgroundUse: false, state: "auth_required", modelCount: 0 };
	assert.deepEqual(await (await op({ op: "connect" })).json(), signedOut);
	assert.deepEqual(await (await op()).json(), signedOut);
	assert.equal(existsSync(authLog), false);
	assert.equal((await (await op({ op: "login" })).json()).state, "signing_in");
	assert.equal((await (await op({ op: "login" })).json()).state, "signing_in");
	await until(async () => (await (await op()).json()).state === "connected");
	assert.deepEqual(await (await op()).json(), { state: "connected", modelCount: 3, enabled: true, allowBackgroundUse: false });
	assert.deepEqual(readFileSync(authLog, "utf8").trim().split("\n").map(line => JSON.parse(line)), [{ methodId: "oauth-personal" }]);
	assert.equal((await op({ op: "login" })).status, 409);
});

test("the app route handles status and connection controls, and generic settings writes cannot bypass them", async () => {
	const { GET, POST } = await import("../app/api/antigravity/route.ts");
	assert.equal((await (await GET(request())).json()).state, "disabled");
	const response = await POST(request({ op: "connect" }));
	assert.equal((await response.json()).state, "cli_missing");
	const { PUT } = await import("../app/api/settings/[section]/route.ts");
	const bypass = await PUT(new Request(`${origin}/api/settings/antigravity`, {
		method: "PUT", body: JSON.stringify({ enabled: true, allowBackgroundUse: true }),
	}), { params: Promise.resolve({ section: "antigravity" }) });
	assert.equal(bypass.status, 404);
	assert.equal((await (await GET(request())).json()).allowBackgroundUse, false);
});

test("an older CLI reports an update requirement without publishing models or installation paths", async () => {
	const oldCli = path.join(dir, "private-install-path.mjs");
	writeFileSync(oldCli, '#!/usr/bin/env node\nconsole.log("Available subcommands:\\n  update   Update");\n', { mode: 0o700 });
	process.env.LH_ANTIGRAVITY_BIN = oldCli;
	const { antigravityControlsResponse } = await import("../src/server/antigravity-connection.ts");
	const response = await antigravityControlsResponse(request({ op: "connect" }));
	assert.deepEqual(await response.json(), { state: "acp_unsupported", enabled: true, modelCount: 0, allowBackgroundUse: false });
});

for (const command of ["cancel", "disconnect"] as const) test(`${command} ends the outstanding CLI sign-in without publishing a late result`, async () => {
	process.env.LH_ANTIGRAVITY_BIN = binary;
	const loginMarker = path.join(dir, `marker-${command}`);
	const lifecycleLog = path.join(dir, `lifecycle-${command}`);
	writeFileSync(binary + ".json", JSON.stringify({ authRequired: true, loginMarker, lifecycleLog, loginDelayMs: 30_000 }));
	const { antigravityControlsResponse } = await import("../src/server/antigravity-connection.ts");
	const op = (command?: unknown) => antigravityControlsResponse(request(command));
	await op({ op: "connect" });
	await op({ op: "login" });
	let loginPid = 0;
	await until(() => {
		for (const line of readFileSync(lifecycleLog, "utf8").trim().split("\n")) {
			const entry = JSON.parse(line) as { pid: number; method: string };
			if (entry.method === "authenticate") loginPid = entry.pid;
		}
		return loginPid > 0;
	});
	const response = await op({ op: command });
	assert.equal((await response.json()).state, command === "cancel" ? "auth_required" : "disabled");
	await until(() => { try { process.kill(loginPid, 0); return false; } catch { return true; } });
	assert.equal(existsSync(loginMarker), false);
	assert.equal((await (await op()).json()).modelCount, 0);
});

test("a restarted server rediscovers the CLI session and honours the separately saved consent", async () => {
	process.env.LH_ANTIGRAVITY_BIN = binary;
	const { antigravityControlsResponse } = await import("../src/server/antigravity-connection.ts");
	await antigravityControlsResponse(request({ op: "connect" }));
	await antigravityControlsResponse(request({ op: "consent", enabled: true }));
	const script = `
		import { antigravityControlsResponse, antigravityBackgroundAllowed } from "./src/server/antigravity-connection.ts";
		const response = await antigravityControlsResponse(new Request("http://localhost/api/antigravity", { headers: { "x-learnharness-antigravity": "1" } }));
		console.log(JSON.stringify([await response.json(), antigravityBackgroundAllowed()]));
	`;
	const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { timeout: 30_000 });
	assert.deepEqual(JSON.parse(stdout), [{ state: "connected", enabled: true, allowBackgroundUse: true, modelCount: 3 }, true]);
});

test("concurrent catalog reads share one CLI discovery; fresh reads never open a sign-in or send a prompt", async () => {
	process.env.LH_ANTIGRAVITY_BIN = binary;
	const lifecycleLog = path.join(dir, "catalog-requests");
	writeFileSync(binary + ".json", JSON.stringify({ lifecycleLog }));
	const { antigravityControlsResponse } = await import("../src/server/antigravity-connection.ts");
	const simultaneous = await Promise.all(Array.from({ length: 6 }, () => antigravityControlsResponse(request({ op: "connect" }))));
	for (const response of simultaneous) assert.equal((await response.json()).modelCount, 3);
	await antigravityControlsResponse(request());
	const methods = readFileSync(lifecycleLog, "utf8").trim().split("\n").map(line => JSON.parse(line).method);
	assert.equal(methods.filter(method => method === "session/new").length, 1);
	assert.ok(!methods.includes("session/prompt") && !methods.includes("authenticate"));
});

test("an observed loss of CLI authentication revokes the old consent even when its first write fails", async t => {
	process.env.LH_ANTIGRAVITY_BIN = binary;
	const { antigravityControlsResponse, antigravityBackgroundAllowed, refreshAntigravityConnection } = await import("../src/server/antigravity-connection.ts");
	const op = (command: unknown) => antigravityControlsResponse(request(command));
	await op({ op: "connect" });
	await op({ op: "consent", enabled: true });
	const originalRename = fs.renameSync;
	const failingDisk = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
		if (to === settingsFile) throw new Error("test storage failure");
		return originalRename(from, to);
	});
	writeFileSync(binary + ".json", JSON.stringify({ authRequired: true }));
	await refreshAntigravityConnection(true); // One connection cannot break a whole catalog refresh.
	assert.equal(antigravityBackgroundAllowed(), false);
	writeFileSync(binary + ".json", "{}"); // A new personal CLI session becomes available.
	await refreshAntigravityConnection(true);
	assert.equal(antigravityBackgroundAllowed(), false);
	failingDisk.mock.restore();
	assert.deepEqual(await (await op({ op: "refresh" })).json(), { state: "connected", enabled: true, allowBackgroundUse: false, modelCount: 3 });
	assert.equal(JSON.parse(readFileSync(settingsFile, "utf8")).antigravity.allowBackgroundUse, false);
});

async function grantedEngine() {
	process.env.LH_ANTIGRAVITY_BIN = binary;
	const { antigravityControlsResponse } = await import("../src/server/antigravity-connection.ts");
	const { providerKeyPresent } = await import("../src/server/keys.ts");
	const { piEngineForSpec } = await import("../src/agent/models.ts");
	const { normalizeContext } = await import("@earendil-works/pi-ai");
	const control = async (command?: unknown) => (await antigravityControlsResponse(request(command))).json();
	await control({ op: "connect" });
	assert.equal((await control({ op: "consent", enabled: true })).allowBackgroundUse, true);
	assert.equal(providerKeyPresent("antigravity"), true);
	const engine = piEngineForSpec({ provider: "antigravity", id: "gemini-fixture-pro" }, true);
	const context = normalizeContext({ messages: [{ role: "user", content: "Count to two.", timestamp: 1 }] });
	return { control, run: () => engine.streamFn(engine.model, context).result() };
}

for (const method of ["session/new", "session/prompt"]) test(`a runtime auth_required from ${method} durably revokes the current connection before any catalog refresh`, async () => {
	const { control, run } = await grantedEngine();
	const { antigravityBackgroundAllowed, antigravityScope, reportAntigravityAuthRequired } = await import("../src/agent/antigravity-admission.ts");
	const { antigravityErrorCode } = await import("../src/agent/antigravity/errors.ts");
	const oldScope = antigravityScope("gemini-fixture-pro");
	const lifecycleLog = path.join(dir, method.replace("/", "-"));
	const scenario = method === "session/new" ? { authRequired: true } : { promptError: { code: -32000, message: "private CLI detail" } };
	writeFileSync(binary + ".json", JSON.stringify({ lifecycleLog, ...scenario }));
	const failed = await run();
	assert.equal(failed.stopReason, "error");
	assert.equal(antigravityErrorCode(failed), "auth_required");
	assert.doesNotMatch(failed.errorMessage ?? "", /private/);
	const methods = readFileSync(lifecycleLog, "utf8").trim().split("\n").map(line => JSON.parse(line).method);
	assert.ok(methods.includes(method));
	assert.equal(methods.includes("session/prompt"), method === "session/prompt");

	writeFileSync(binary + ".json", "{}"); // Model the external CLI signing in again before any status read.
	assert.equal(JSON.parse(readFileSync(settingsFile, "utf8")).antigravity.allowBackgroundUse, false);
	assert.equal(antigravityBackgroundAllowed(), false);
	assert.deepEqual(await control(), { state: "auth_required", enabled: true, allowBackgroundUse: false, modelCount: 0 });
	assert.deepEqual(await control({ op: "refresh" }), { state: "connected", enabled: true, allowBackgroundUse: false, modelCount: 3 });
	await control({ op: "consent", enabled: true });
	const newScope = antigravityScope(oldScope.selectedModelId);
	assert.ok(newScope.epoch > oldScope.epoch);
	reportAntigravityAuthRequired(oldScope); // A second request from the lost connection reported late.
	assert.deepEqual(await control(), { state: "connected", enabled: true, allowBackgroundUse: true, modelCount: 3 });
	assert.equal(antigravityScope(newScope.selectedModelId).epoch, newScope.epoch);
	assert.equal(JSON.parse(readFileSync(settingsFile, "utf8")).antigravity.allowBackgroundUse, true);
});

test("an unrelated runtime error mentioning authentication leaves the current connection and grant intact", async () => {
	const { control, run } = await grantedEngine();
	writeFileSync(binary + ".json", JSON.stringify({ promptError: { code: -32603, message: "authentication required: private CLI detail" } }));
	const failed = await run();
	assert.equal(failed.stopReason, "error");
	assert.deepEqual(await control(), { state: "connected", enabled: true, allowBackgroundUse: true, modelCount: 3 });
	assert.equal(JSON.parse(readFileSync(settingsFile, "utf8")).antigravity.allowBackgroundUse, true);
});
