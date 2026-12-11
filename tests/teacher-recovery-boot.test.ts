import assert from "node:assert/strict";
import test from "node:test";
import { startTeacherRecovery } from "../src/server/teacher-recovery-boot.ts";
import type { TeacherCheckpoint } from "../src/server/teacher-recovery-journal.ts";

function entry(chatId: string): TeacherCheckpoint {
	return { chatId, token: chatId, base: ["input"], text: "", uncertain: false };
}

test("startup resumes every recorded chat without a viewer; concurrent registration does not dispatch twice", async () => {
	const state = {}, seen: string[] = [];
	let scans = 0;
	const list = () => { scans++; return [entry("a"), entry("b")]; };
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const resume = async (item: TeacherCheckpoint) => { seen.push(item.chatId); await gate; };
	const first = startTeacherRecovery(state, list, resume);
	assert.equal(startTeacherRecovery(state, list, resume), first);
	await Promise.resolve();
	assert.deepEqual(seen, ["a", "b"]);
	release();
	await first;
	await startTeacherRecovery(state, list, resume);
	assert.equal(scans, 1);
	assert.deepEqual(seen, ["a", "b"]);
});

test("a failed recovery does not strand a different chat", async () => {
	let resumed = false;
	await startTeacherRecovery({}, () => [entry("failed"), entry("ok")], async ({ chatId }) => {
		if (chatId === "failed") throw new Error("unavailable");
		resumed = true;
	});
	assert.equal(resumed, true);
});
