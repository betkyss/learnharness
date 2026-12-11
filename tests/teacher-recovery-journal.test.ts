import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test, type TestContext } from "node:test";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-teacher-recovery-"));
const dataDir = path.join(temp, "store");
const journalDir = path.join(dataDir, "teacher-recovery");
const originalDataDir = process.env.LH_DATA_DIR;
process.env.LH_DATA_DIR = dataDir;
after(() => {
	if (originalDataDir === undefined) delete process.env.LH_DATA_DIR;
	else process.env.LH_DATA_DIR = originalDataDir;
	fs.rmSync(temp, { recursive: true, force: true });
});
const journalURL = new URL("../src/server/teacher-recovery-journal.ts", import.meta.url);
const { startTeacherCheckpoint, readTeacherCheckpoint, listTeacherCheckpoints, clearTeacherCheckpoint } = await import("../src/server/teacher-recovery-journal.ts");
beforeEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

function fileFor(chatId: string): string {
	return path.join(journalDir, `${createHash("sha256").update(JSON.stringify(chatId)).digest("hex")}.json`);
}

function child(body: string) {
	const loader = import.meta.resolve("tsx");
	const run = spawnSync(process.execPath, ["--import", loader, "--input-type=module", "--eval", `
		import fs from "node:fs";
		import * as journal from ${JSON.stringify(journalURL.href)};
		${body}
	`], { encoding: "utf8", env: { ...process.env, LH_DATA_DIR: dataDir }, timeout: 15_000 });
	assert.ifError(run.error);
	return run;
}

function symlink(t: TestContext, target: string, link: string, type: "file" | "dir"): boolean {
	try {
		fs.symlinkSync(target, link, type);
		return true;
	} catch (error) {
		if (process.platform !== "win32" || !["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
		t.skip("symlink creation requires additional privileges on this Windows host");
		return false;
	}
}

test("journal is lazy; start claims a snapshot and save replaces its text and uncertainty", () => {
	assert.equal(readTeacherCheckpoint("chat"), undefined);
	assert.deepEqual(listTeacherCheckpoints(), []);
	clearTeacherCheckpoint("chat", "missing");
	assert.equal(fs.existsSync(dataDir), false);

	const base = ["user-message"];
	const writer = startTeacherCheckpoint("chat", base);
	const initial = readTeacherCheckpoint("chat")!;
	assert.ok(initial.token);
	assert.deepEqual(initial, { chatId: "chat", token: initial.token, base: ["user-message"], text: "", uncertain: false });
	base.push("mutated-by-caller");
	writer.save("one\n🌱", true);
	assert.deepEqual(listTeacherCheckpoints(), [{ ...initial, text: "one\n🌱", uncertain: true }]);
	writer.save("replacement", false);
	assert.deepEqual(readTeacherCheckpoint("chat"), { ...initial, text: "replacement" });
});

test("stale writers are fenced even across module instances, and clear requires the current token", async () => {
	const old = startTeacherCheckpoint("chat", ["old"]);
	old.save("old reply", true);
	const oldToken = readTeacherCheckpoint("chat")!.token;
	const reloaded: typeof import("../src/server/teacher-recovery-journal.ts") = await import(`${journalURL.href}?reloaded`);
	assert.notEqual(reloaded.startTeacherCheckpoint, startTeacherCheckpoint);
	const current = reloaded.startTeacherCheckpoint("chat", ["new"]);
	const claimed = readTeacherCheckpoint("chat")!;
	assert.notEqual(claimed.token, oldToken);
	assert.deepEqual(claimed.base, ["new"]);
	assert.equal(claimed.text, "");
	assert.equal(claimed.uncertain, false);

	const other = startTeacherCheckpoint("other", []);
	const otherRecord = readTeacherCheckpoint("other")!;
	current.save("new reply", true);
	const saved = readTeacherCheckpoint("chat")!;
	old.save("late text", false);
	old.clear();
	clearTeacherCheckpoint("chat", oldToken);
	clearTeacherCheckpoint("chat", otherRecord.token);
	assert.deepEqual(readTeacherCheckpoint("chat"), saved);

	const leftover = `${fileFor("chat")}.tmp-crashed`;
	fs.writeFileSync(leftover, "abandoned partial text");
	clearTeacherCheckpoint("chat", saved.token);
	assert.equal(fs.existsSync(leftover), false);
	current.save("must not resurrect", true);
	current.clear();
	assert.deepEqual(listTeacherCheckpoints(), [otherRecord]);
	other.clear();
	assert.deepEqual(listTeacherCheckpoints(), []);
});

test("a fresh process recovers a saved checkpoint and ignores a crash before rename", () => {
	const run = child(`
		const writer = journal.startTeacherCheckpoint("chat", ["base"]);
		writer.save("recovered text", true);
		const rename = fs.renameSync;
		fs.renameSync = (from, to) => {
			if (String(to).endsWith(".json")) process.exit(77);
			return rename(from, to);
		};
		writer.save("not committed", false);
	`);
	assert.equal(run.status, 77, run.stderr);
	assert.equal(fs.readdirSync(journalDir).filter((name) => name.includes(".tmp-")).length, 1);
	const restart = child(`
		console.log(JSON.stringify({ one: journal.readTeacherCheckpoint("chat"), all: journal.listTeacherCheckpoints() }));
	`);
	assert.equal(restart.status, 0, restart.stderr);
	const saved = readTeacherCheckpoint("chat")!;
	assert.deepEqual(saved, { chatId: "chat", token: saved.token, base: ["base"], text: "recovered text", uncertain: true });
	assert.deepEqual(JSON.parse(restart.stdout), { one: saved, all: [saved] });
});

test("a failed claim keeps the previous checkpoint and its writer current", (t) => {
	const writer = startTeacherCheckpoint("chat", []);
	writer.save("committed", true);
	const saved = readTeacherCheckpoint("chat")!;
	const rename = t.mock.method(fs, "renameSync", () => { throw Object.assign(new Error("rename failed"), { code: "EIO" }); });
	assert.throws(() => startTeacherCheckpoint("chat", ["new"]), { code: "EIO" });
	assert.deepEqual(readTeacherCheckpoint("chat"), saved);
	assert.deepEqual(fs.readdirSync(journalDir), [path.basename(fileFor("chat"))]);
	rename.mock.restore();
	writer.save("still current", false);
	assert.deepEqual(readTeacherCheckpoint("chat"), { ...saved, text: "still current", uncertain: false });
});

test("listing skips malformed, misplaced, and non-file records; start can replace corrupt JSON", () => {
	startTeacherCheckpoint("good", []).save("usable", true);
	const good = readTeacherCheckpoint("good")!;
	fs.writeFileSync(fileFor("broken-json"), "{");
	fs.writeFileSync(fileFor("broken-shape"), JSON.stringify({ ...good, chatId: "broken-shape", base: [null] }));
	fs.writeFileSync(fileFor("misplaced"), JSON.stringify(good));
	fs.mkdirSync(fileFor("directory"));
	fs.writeFileSync(path.join(journalDir, "unrelated.json"), JSON.stringify(good));
	for (const id of ["broken-json", "broken-shape", "misplaced", "directory"]) assert.equal(readTeacherCheckpoint(id), undefined);
	assert.deepEqual(listTeacherCheckpoints(), [good]);
	startTeacherCheckpoint("broken-json", []).save("replaced", false);
	assert.equal(readTeacherCheckpoint("broken-json")?.text, "replaced");
});

test("untrusted chat IDs become safe filenames and new POSIX data is private", () => {
	const ids = ["../../escape", path.join(temp, "absolute.json"), "a\\..\\CON", "chat\0id", "\ud800", "\ufffd"];
	for (const id of ids) startTeacherCheckpoint(id, []).save(id, false);
	assert.deepEqual(fs.readdirSync(dataDir), ["teacher-recovery"]);
	assert.deepEqual(fs.readdirSync(journalDir).sort(), ids.map((id) => path.basename(fileFor(id))).sort());
	assert.deepEqual(new Set(listTeacherCheckpoints().map((record) => record.chatId)), new Set(ids));
	if (process.platform !== "win32") {
		assert.equal(fs.statSync(journalDir).mode & 0o777, 0o700);
		for (const id of ids) assert.equal(fs.statSync(fileFor(id)).mode & 0o777, 0o600);
	}
});

test("a record symlink is neither read nor mutated through its target", (t) => {
	const writer = startTeacherCheckpoint("chat", []);
	writer.save("keep the target", true);
	const file = fileFor("chat");
	const outside = path.join(temp, "outside-record.json");
	const original = fs.readFileSync(file, "utf8");
	fs.renameSync(file, outside);
	if (!symlink(t, outside, file, "file")) return;
	assert.equal(readTeacherCheckpoint("chat"), undefined);
	assert.deepEqual(listTeacherCheckpoints(), []);
	writer.save("do not follow", false);
	writer.clear();
	assert.ok(fs.lstatSync(file).isSymbolicLink());
	startTeacherCheckpoint("chat", []).save("safe replacement", false);
	assert.ok(fs.lstatSync(file).isFile());
	assert.equal(fs.readFileSync(outside, "utf8"), original);
});

test("the journal will not use a symlinked directory", (t) => {
	const writer = startTeacherCheckpoint("chat", []);
	const outside = path.join(temp, "outside-directory");
	const contents = fs.readFileSync(fileFor("chat"), "utf8");
	fs.renameSync(journalDir, outside);
	if (!symlink(t, outside, journalDir, "dir")) return;
	assert.equal(readTeacherCheckpoint("chat"), undefined);
	assert.deepEqual(listTeacherCheckpoints(), []);
	writer.save("no write", true);
	writer.clear();
	assert.throws(() => startTeacherCheckpoint("another", []));
	const name = path.basename(fileFor("chat"));
	assert.deepEqual(fs.readdirSync(outside), [name]);
	assert.equal(fs.readFileSync(path.join(outside, name), "utf8"), contents);
});
