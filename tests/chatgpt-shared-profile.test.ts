import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const { fileStore, SCOPES } = createRequire(import.meta.url)("../electron/chatgpt.cjs");
async function profile(t: TestContext) {
	const dir = await mkdtemp(path.join(tmpdir(), "lh-shared-login-"));
	const file = path.join(dir, "fixture-profile.json");
	const record = (id: string) => ({ id, subject: id, clientId: `fixture-${id}`, issuer: "https://auth.openai.com", tokens: {
		accessToken: "fixture-access-before", refreshToken: "fixture-before", idToken: "fixture-id", expiresAt: 0, scopes: SCOPES,
	} });
	await fileStore(file).write({ version: 1, hostId: "fixture-host", activeId: "A", registrations: [record("A"), record("B")] });
	const stops: (() => Promise<void>)[] = [];
	t.after(async () => { await Promise.all(stops.map(stop => stop())); await rm(dir, { recursive: true, force: true }); });
	return () => {
		const child = fork(new URL("./fixtures/chatgpt-profile-peer.cjs", import.meta.url), [file], { execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"] });
		const exited = once(child, "exit");
		const stop = async () => { if (!child.killed) child.kill(); await exited; };
		stops.push(stop);
		let sequence = 0;
		function call(op: string, value?: unknown) {
			const id = ++sequence;
			return new Promise<any>((resolve, reject) => {
				const done = (message: any) => { if (message.id !== id) return; child.off("message", done); message.error ? reject(new Error(message.error)) : resolve(message.result); };
				child.on("message", done); child.send({ id, op, value });
			});
		}
		return { call, stop, child };
	};
}

test("desktop and web share one rotation, consent, account selection and logout across cold restarts", { timeout: 20000 }, async t => {
	const start = await profile(t);
	const desktop = start(), web = start();
	await Promise.all([desktop.call("status"), web.call("status")]);
	const found = await Promise.all([desktop.call("models"), web.call("models")]);
	assert.equal(found[0].rotations + found[1].rotations, 1);
	for (const result of found) assert.equal(result.models[0]?.id, "fixture-model");
	const backgroundRevoked = new Promise<void>(resolve => {
		const changed = (packet: any) => { if (packet.invalidate === "background") { desktop.child.off("message", changed); resolve(); } };
		desktop.child.on("message", changed);
	});
	await web.call("consent", false); await backgroundRevoked;
	assert.equal((await desktop.call("status")).allowBackgroundUse, false);
	await desktop.call("select", "B"); assert.equal((await web.call("status")).activeId, "B");
	await web.call("select", "A");
	await Promise.all([desktop.stop(), web.stop()]);
	const reboot = start(), phone = start();
	assert.equal((await reboot.call("status")).activeId, "A");
	assert.equal((await phone.call("models")).rotations, 0);
	const logout = await reboot.call("logout", "A");
	assert.equal(logout.error, null, "logout revoked the rotated token");
	assert.equal((await phone.call("status")).activeId, null);
	assert.deepEqual((await phone.call("models")).models, []);
	assert.equal((await start().call("status")).activeId, null, "restart cannot resurrect a logged out registration");
});

test("exiting while holding the profile lock does not strand a new process", { timeout: 10000 }, async t => {
	const start = await profile(t), old = start();
	assert.equal(await old.call("hold"), "held");
	const after = start().call("status");
	await old.stop(); assert.equal((await after).activeId, "A");
});
