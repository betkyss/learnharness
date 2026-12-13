import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

// Only the disposable PATH fixture is allowed to see ACP requests.
const dir = mkdtempSync(path.join(tmpdir(), "lh-antigravity-connection-"));
const settingsFile = path.join(dir, "settings.json");
const log = path.join(dir, "requests");
const marker = path.join(dir, "signed-in");
const original = { ...process.env };
process.env.LH_DATA_DIR = dir;
process.env.LH_AUTH_FILE = path.join(dir, "auth.json");
process.env.PATH = dir + path.delimiter + original.PATH;
writeFileSync(path.join(dir, "agy"), `#!/usr/bin/env node
const fs = require('node:fs');
const log = ${JSON.stringify(log)}, marker = ${JSON.stringify(marker)};
if (process.argv[2] === '--version') { console.log(process.env.TEST_AGY_VERSION || '1.5.28'); process.exit(); }
if (process.argv.slice(2).join(' ') !== 'acp --stdio --include-default-customizations=false --sandbox') process.exit(1);
const rl = require('node:readline').createInterface({ input: process.stdin });
rl.on('line', line => {
  const {id, method, params} = JSON.parse(line);
  fs.appendFileSync(log, JSON.stringify({method,params,pid:process.pid})+'\\n');
  const send = payload => console.log(JSON.stringify({jsonrpc:'2.0', id, ...payload}));
  const fail = () => send({error:{code:-32000,message:'private https://private.invalid/auth?SECRET'}});
  if (method === 'initialize') send({result:{protocolVersion:1, agentInfo:{name:'Antigravity ACP Server',version:process.env.TEST_RUNTIME || '1.5.28'},authMethods:[{id:process.env.TEST_METHOD || 'oauth-personal'}]}});
  else if (method === 'authenticate') {
    console.error('private sign-in URL');
    if (process.env.TEST_LOGIN === 'fail') return fail();
    setTimeout(() => { fs.writeFileSync(marker,'ok'); send({result:{}}); },process.env.TEST_LOGIN === 'wait' ? 30000 : 100);
  } else if (method === 'session/new' && fs.existsSync(marker)) send({result:{sessionId:'fixture',configOptions:[{id:'model',type:'select',currentValue:'test',options:[{value:'test',name:'Test'}]}]}});
  else fail();
});
`, { mode: 0o700 });
after(() => {
	for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
	Object.assign(process.env, original);
	rmSync(dir, { recursive: true, force: true });
});

const { settingsStore } = await import("../src/store/settings.ts");
const { antigravityEnabled, antigravityAvailable } = await import("../src/server/antigravity-config.ts");
const { GET, POST } = await import("../app/api/antigravity/route.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const origin = "https://192.0.2.67:8443";
const headers = { "x-learnharness-antigravity": "1" };
const get = (force = false) => GET(new Request(`${origin}/api/antigravity${force ? "" : "?refresh=cached"}`, { headers }));
function post(command: unknown, extra: Record<string, string> = {}) {
	return POST(new Request(`${origin}/api/antigravity`, { method: "POST", headers: { ...headers, origin, "content-type": "application/json", ...extra }, body: JSON.stringify(command) }));
}
async function toggle(enabled: boolean) {
	const response = await PUT(new Request(`${origin}/api/settings/antigravity`, {
		method: "PUT", body: JSON.stringify({ enabled }),
	}), { params: Promise.resolve({ section: "antigravity" }) });
	assert.equal(response.status, 200);
	assert.deepEqual((await response.json()).settings.antigravity, { enabled });
}
function requests(): { method: string; pid: number; params: unknown }[] {
	return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
}
async function until(condition: () => Promise<boolean> | boolean) {
	const deadline = Date.now() + 10_000;
	while (!await condition()) {
		assert.ok(Date.now() < deadline, "timed out waiting for fixture");
		await delay(20);
	}
}

beforeEach(async () => {
	await toggle(false);
	for (const name of ["TEST_AGY_VERSION", "TEST_RUNTIME", "TEST_METHOD", "TEST_LOGIN"]) delete process.env[name];
	rmSync(marker, { force: true });
	writeFileSync(log, "");
	writeFileSync(settingsFile, JSON.stringify({ version: 1, general: { autoUpdate: false } }));
});

test("legacy disk grants require both affirmative booleans; missing background consent stays off until explicit re-enable", async () => {
	for (const [prefs, enabled] of [
		[{ enabled: true }, false], [{ enabled: true, allowBackgroundUse: false }, false],
		[{ enabled: true, allowBackgroundUse: "true" }, false], [{ enabled: true, allowBackgroundUse: null }, false],
		[{ enabled: false, allowBackgroundUse: true }, false], [{ enabled: true, allowBackgroundUse: true }, true],
	] as const) {
		writeFileSync(settingsFile, JSON.stringify({ version: 1, antigravity: prefs, general: { autoUpdate: false } }));
		const migrated = settingsStore.readSettings()!;
		assert.deepEqual(migrated.antigravity, { enabled });
		assert.equal(antigravityEnabled(), enabled);
		settingsStore.writeSettings({ ...migrated, graph: { enabled: false } });
		assert.equal(antigravityEnabled(), enabled);
		assert.doesNotMatch(readFileSync(settingsFile, "utf8"), /allowBackgroundUse/);
		if (!enabled) {
			assert.equal((await get()).status, 403);
			await toggle(true);
			assert.equal(antigravityEnabled(), true);
		}
		assert.deepEqual(settingsStore.readSettings()?.general, { autoUpdate: false });
		await toggle(false);
		assert.equal(antigravityEnabled(), false);
	}
	assert.deepEqual(requests(), []);
});

test("same-origin intent and bounded exact controls are required; neither enabling nor checking logs in", async () => {
	assert.equal((await post({ op: "login" })).status, 409);
	await toggle(true);
	assert.equal((await post({ op: "login" })).status, 409);
	const invalidChecks: Record<string, string>[] = [{ "sec-fetch-site": "same-site" }, { "x-learnharness-antigravity": "0" }];
	for (const invalid of invalidChecks) {
		assert.equal((await GET(new Request(`${origin}/api/antigravity`, { headers: { ...headers, ...invalid } }))).status, 403);
	}
	const result = await get();
	assert.equal(result.headers.get("cache-control"), "no-store");
	assert.doesNotMatch(await result.text(), /private|SECRET/);
	const invalidOrigins: Record<string, string>[] = [{ origin: "" }, { origin: "https://foreign.invalid" }, { "sec-fetch-site": "same-site" }, { "x-learnharness-antigravity": "0" }, { host: "foreign.invalid" }];
	for (const extra of invalidOrigins) {
		assert.equal((await post({ op: "login" }, extra)).status, 403);
	}
	assert.equal((await post({ op: "login" }, { "content-type": "text/plain" })).status, 415);
	assert.equal((await post({ op: "login", token: "x".repeat(5000) })).status, 413);
	for (const command of [{ op: "consent", enabled: true }, { op: "connect" }, { op: "login", token: "secret" }]) {
		assert.equal((await post(command)).status, 400);
	}
	assert.deepEqual(requests().map(row => row.method), ["initialize", "session/new"]);
});

test("only explicit sign-in starts one personal OAuth request, then refreshes the upstream catalog", async () => {
	await toggle(true);
	const first = await (await get()).json();
	assert.equal(first.state, "meets-minimum");
	assert.equal(first.version, "1.5.28");
	assert.ok(first.catalogError);
	for (let i = 0; i < 2; i++) assert.deepEqual(await (await post({ op: "login" })).json(), { login: "signing_in" });
	assert.equal((await (await get()).json()).login, "signing_in");
	await until(() => antigravityAvailable());
	assert.deepEqual(await (await get()).json(), { state: "meets-minimum", version: "1.5.28", minimumVersion: "1.5.28", modelCount: 1 });
	assert.deepEqual(requests().filter(row => row.method === "authenticate").map(row => row.params), [{ methodId: "oauth-personal" }]);
	assert.ok(!requests().some(row => row.method === "session/prompt"));
	assert.equal((await post({ op: "login" })).status, 409);
	await toggle(false);
	assert.equal(antigravityAvailable(), false);
});

for (const action of ["cancel", "disable"]) test(`${action} stops the outstanding CLI and fences late results`, async () => {
	process.env.TEST_LOGIN = "wait";
	await toggle(true);
	await get();
	await post({ op: "login" });
	await until(() => requests().some(row => row.method === "authenticate"));
	const pid = requests().find(row => row.method === "authenticate")!.pid;
	assert.equal((await (await get(true)).json()).login, "signing_in");
	assert.equal(requests().filter(row => row.method === "session/new").length, 1, "polls must not compete with sign-in");
	if (action === "cancel") assert.deepEqual(await (await post({ op: "cancel" })).json(), { login: null });
	else await toggle(false);
	await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
	assert.equal(existsSync(marker), false);
	assert.equal(antigravityAvailable(), false);
	assert.equal(antigravityEnabled(), action === "cancel");
});

test("old installation blocks discovery and login", async () => {
	process.env.TEST_AGY_VERSION = "1.5.27";
	await toggle(true);
	assert.equal((await (await get()).json()).state, "update-required");
	assert.equal((await post({ op: "login" })).status, 409);
	assert.deepEqual(requests(), []);
});

for (const [key, value] of [["TEST_RUNTIME", "1.5.27"], ["TEST_METHOD", "unknown"], ["TEST_LOGIN", "fail"]] as const) test(`${key} fails closed without exposing CLI diagnostics`, async () => {
	process.env[key] = value;
	await toggle(true);
	await get();
	await post({ op: "login" });
	await until(async () => (await (await get()).json()).login === "failed");
	assert.doesNotMatch(await (await get()).text(), /private|SECRET/);
	assert.equal(requests().some(row => row.method === "authenticate"), key === "TEST_LOGIN");
	assert.equal(antigravityAvailable(), false);
});
