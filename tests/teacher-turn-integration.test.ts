import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, after } from "node:test";
import { Type } from "typebox";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";

assert.equal(process.env.NODE_ENV, "test");
const dir = mkdtempSync(join(tmpdir(), "teacher-turn-test-"));
process.env.LH_DATA_DIR = dir;
process.env.OPENROUTER_API_KEY = "test-key";
after(() => rmSync(dir, { recursive: true, force: true }));
const { handleChatInput, resumeInterruptedTeacher } = await import("../src/server/chat-handler.ts");
const { readTeacherCheckpoint: read, startTeacherCheckpoint: start } = await import("../src/server/teacher-recovery-journal.ts");
const { recoveredPrefix } = await import("../src/server/teacher-turn-progress.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { stores } = await import("../src/server/stores.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { runningTurn, abortTurn } = await import("../src/server/turn-runs.ts");
const store = stores.chatStore;
const chat = () => {
	const { id } = store.createChat("journal test");
	store.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	return id;
};
function orphan(id: string, text: string, uncertain: boolean) {
	const input = newUserMessage("Explain this");
	store.saveMessages(id, [input]);
	start(id, [input.id]).save(text, uncertain);
	return read(id)!;
}
function latch() {
	let release!: () => void;
	return { promise: new Promise<void>(r => { release = r; }), release };
}
const drain = async (id: string) => {
	const handle = runningTurn(id);
	if (handle) await new Response(handle.subscribe()).text();
};

test("journal is armed from durable input and has prose + uncertainty inside the first real tool execution", async () => {
	const id = chat();
	const toolEntered = latch(), finish = latch();
	const faux = createFauxCore({});
	faux.setResponses([fauxAssistantMessage([fauxThinking("private"), fauxText("First part."), fauxToolCall("work", {})]), fauxAssistantMessage("Done.")]);
	const ack = await handleChatInput(id, { type: "text", text: "Start" }, opts => createTeacherAgent(undefined, {
		...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple }, tools: {
			work: { name: "work", label: "work", description: "test", parameters: Type.Object({}), execute: async () => {
				toolEntered.release(); await finish.promise;
				return { content: [{ type: "text", text: "ok" }], details: {} };
			} },
		},
	}));
	assert.equal(ack.status, 200);
	await toolEntered.promise;
	const cp = read(id)!;
	const draining = drain(id);
	try {
		assert.deepEqual(cp.base, store.getChat(id)!.messages.map(m => m.id));
		assert.equal(cp.text, "First part.");
		assert.equal(cp.uncertain, true);
	} finally { finish.release(); await draining; }
	assert.equal(read(id), undefined);
});

for (const uncertain of [false, true]) test(`two boot scans and a mount produce one continuation (uncertain=${uncertain})`, async () => {
	const id = chat();
	const cp = orphan(id, "Earlier prose.", uncertain);
	// Crash in the two-write promotion window: already published, never duplicate.
	store.saveMessages(id, [...store.getChat(id)!.messages, recoveredPrefix(cp)!]);
	const faux = createFauxCore({});
	let calls = 0;
	let tools = -1;
	let request: unknown;
	faux.setResponses([context => {
		calls++; request = context.messages;
		tools = getCurrentTools(context.messages).length;
		return fauxAssistantMessage("Remaining prose.");
	}]);
	const factory: NonNullable<Parameters<typeof resumeInterruptedTeacher>[1]> = opts => createTeacherAgent(undefined, { ...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple } });
	const one = resumeInterruptedTeacher(cp, factory);
	const two = resumeInterruptedTeacher(cp, factory);
	const mount = await handleChatInput(id, { type: "continue" }, factory);
	assert.equal(mount.status, 409);
	await Promise.all([one, two]); await drain(id);
	assert.equal(calls, 1);
	assert.equal(tools === 0, uncertain);
	assert.match(JSON.stringify(request), /Earlier prose\./);
	assert.equal((JSON.stringify(request).match(/"role":"user"/g) ?? []).length, 1);
	const messages = store.getChat(id)!.messages;
	assert.deepEqual(messages.map(m => m.role), ["user", "assistant", "assistant"]);
	assert.deepEqual(messages.slice(1).map(m => m.content), [[fauxText(uncertain ? "Earlier prose.\n\nA tool action was interrupted. Its outcome is unknown." : "Earlier prose.")], [fauxText("Remaining prose.")]]);
	assert.equal(read(id), undefined);
	await resumeInterruptedTeacher(cp, factory);
	assert.equal(calls, 1);
});

test("stale token and changed durable history never replay", async () => {
	const id = chat();
	const old = orphan(id, "Old", true);
	start(id, old.base).save("New", false);
	const next = read(id)!;
	const fail = () => { throw new Error("must not build"); };
	await resumeInterruptedTeacher(old, fail);
	assert.deepEqual(read(id), next);
	store.saveMessages(id, [...store.getChat(id)!.messages, newUserMessage("Another input")]);
	await resumeInterruptedTeacher(next, fail);
	assert.equal(read(id), undefined);
	assert.equal(store.getChat(id)!.messages.length, 2);
});

test("explicit abort disarms before a parked provider returns; construction failures disarm too", async () => {
	const id = chat();
	const gate = latch();
	const faux = createFauxCore({});
	faux.setResponses([async () => { await gate.promise; return fauxAssistantMessage("Late"); }]);
	await handleChatInput(id, { type: "text", text: "input" }, opts => createTeacherAgent(undefined, { ...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple } }));
	const draining = drain(id);
	try {
		assert.ok(read(id));
		assert.deepEqual(abortTurn(id), { ok: true });
		assert.equal(read(id), undefined);
	} finally { gate.release(); await draining; }
	const failure = await handleChatInput(id, { type: "text", text: "again" }, () => { throw new Error("synthetic build failure"); });
	assert.equal(failure.status, 500);
	assert.equal(read(id), undefined);
	assert.equal(runningTurn(id), undefined);
});

test("a second crash just after token rotation cannot downgrade an uncertain promotion", async () => {
	const id = chat();
	const cp = orphan(id, "Earlier text", true);
	const messages = [...store.getChat(id)!.messages, recoveredPrefix(cp)!];
	store.saveMessages(id, messages);
	// The replacement journal has its default empty text / false bit here.
	start(id, messages.map(m => m.id));
	const faux = createFauxCore({});
	let available = -1;
	faux.setResponses([context => {
		available = getCurrentTools(context.messages).length;
		return fauxAssistantMessage("Continued");
	}]);
	await resumeInterruptedTeacher(read(id)!, opts => createTeacherAgent(undefined, { ...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple } }));
	assert.equal(available, 0);
	assert.equal(store.getChat(id)!.messages.length, 3);
	assert.equal(read(id), undefined);
});

test("stream snapshots replace one another and only completed prose joins the next step", async () => {
	const { TeacherTurnProgress } = await import("../src/server/teacher-turn-progress.ts");
	const progress = new TeacherTurnProgress();
	const writes: [string, boolean][] = [];
	progress.arm({ save: (text, uncertain) => writes.push([text, uncertain]), clear() {} }, false);
	const update = (text: string) => {
		const partial = fauxAssistantMessage([fauxText(text)]);
		progress.event({ type: "message_update", message: partial, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text, partial } });
	};
	update("pre");
	assert.deepEqual(writes.at(-1), ["pre", false]);
	update("prefix");
	progress.event({ type: "message_end", message: fauxAssistantMessage("prefix") });
	progress.event({ type: "tool_execution_start", toolCallId: "work", toolName: "work", args: {} });
	assert.deepEqual(writes.at(-1), ["prefix", true]);
	progress.event({ type: "message_end", message: fauxAssistantMessage("suffix") });
	assert.deepEqual(writes.at(-1), ["prefix\n\nsuffix", true]);
	progress.clear();
});
