import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-retired-model-providers-"));
process.env.LH_DATA_DIR = directory;
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
process.env.CODEKEY_API_KEY = "fixture-outside-store";
after(() => fs.rmSync(directory, { recursive: true, force: true }));
const { AUTH_FILE, PATHS, SETTINGS_FILE } = await import("../config.ts");
const { authStore, removeRetiredProviderKeys } = await import("../src/store/auth.ts");
const { resetRetiredModelSelections } = await import("../src/store/retired-models.ts");
const { currentProvider, retiredModel, saveJson, loadJson } = {
	currentProvider: { provider: "openai-codex", id: "current" },
	retiredModel: { provider: "codekey", id: "old" },
	saveJson: (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value)),
	loadJson: (file: string) => JSON.parse(fs.readFileSync(file, "utf8")),
};

test("deletes only the two retired credentials, never external env or other stored keys", async () => {
	const remaining = { OPENAI_API_KEY: "fixture-openai", LH_CUSTOM_STT_AUTH: { key: "fixture-custom", baseUrl: "https://example.test/" } };
	saveJson(AUTH_FILE, { ...remaining, CODEKEY_API_KEY: "fixture-codekey", TOKENDOS_API_KEY: "fixture-tokendos" });
	assert.deepEqual(authStore.authVars(), { OPENAI_API_KEY: "fixture-openai" }, "retired values never get reflected or returned, even before migration");
	const { providerKeyList, keyStatuses, isWritableAuthKey } = await import("../src/server/keys.ts");
	assert.equal(isWritableAuthKey("CODEKEY_API_KEY"), false);
	assert.equal(isWritableAuthKey("TOKENDOS_API_KEY"), false);
	assert.ok(providerKeyList().some(provider => provider.id === "openai"));
	assert.ok(!providerKeyList().some(provider => ["codekey", "tokendos"].includes(provider.id)));
	assert.ok(!keyStatuses().some(key => ["CODEKEY_API_KEY", "TOKENDOS_API_KEY"].includes(key.id)));
	assert.equal(process.env.TOKENDOS_API_KEY, undefined);
	removeRetiredProviderKeys();
	assert.deepEqual(loadJson(AUTH_FILE), remaining);
	assert.equal(process.env.CODEKEY_API_KEY, "fixture-outside-store");
	if (process.platform !== "win32") assert.equal(fs.statSync(AUTH_FILE).mode & 0o777, 0o600);
	const identity = fs.statSync(AUTH_FILE).ino;
	removeRetiredProviderKeys();
	assert.equal(fs.statSync(AUTH_FILE).ino, identity, "already migrated file is not written again");
});

test("resets only known model pins in settings and sessions without changing history or other choices", () => {
	fs.mkdirSync(PATHS.chats, { recursive: true });
	const retiredDos = { ...retiredModel, provider: "tokendos" };
	const options = { thinkingLevel: "high", speed: "fast", cacheRetention: "long" };
	const untouched = { model: currentProvider, thinkingLevel: "low" };
	const settings = {
		version: 1,
		models: { strong: { ...options, model: retiredModel }, cheap: { model: retiredDos }, vision: untouched },
		agent: { models: { researcher: { model: retiredDos, thinkingLevel: "xhigh" }, auditor: untouched, sideQuestion: { model: retiredModel }, futureRole: { model: retiredModel } } },
		unknown: { model: retiredModel },
	};
	saveJson(SETTINGS_FILE, settings);
	const chatFile = path.join(PATHS.chats, "chat_selected.json");
	const unalteredChat = path.join(PATHS.chats, "chat_other.json");
	const futureChat = path.join(PATHS.chats, "chat_future.json");
	const brokenChat = path.join(PATHS.chats, "chat_broken.json");
	const chat = { version: 2, id: "chat_selected", updatedAt: "original", messages: [{ role: "assistant", model: retiredModel }],
		turns: [{ model: "codekey:old" }], settings: { ...options, model: retiredDos } };
	saveJson(chatFile, chat);
	saveJson(unalteredChat, { ...chat, settings: untouched });
	saveJson(futureChat, { ...chat, version: 3 });
	fs.writeFileSync(brokenChat, "{invalid");
	const otherBefore = fs.readFileSync(unalteredChat, "utf8");
	const futureBefore = fs.readFileSync(futureChat, "utf8");
	assert.equal(resetRetiredModelSelections(), 1, "a corrupt chat is left untouched and cannot interrupt other records");
	assert.deepEqual(loadJson(SETTINGS_FILE), {
		...settings,
		models: { strong: options, cheap: {}, vision: untouched },
		agent: { models: { researcher: { thinkingLevel: "xhigh" }, auditor: untouched, sideQuestion: {}, futureRole: { model: retiredModel } } },
	});
	assert.deepEqual(loadJson(chatFile), { ...chat, settings: options });
	assert.equal(fs.readFileSync(unalteredChat, "utf8"), otherBefore);
	assert.equal(fs.readFileSync(futureChat, "utf8"), futureBefore);
	assert.equal(fs.readFileSync(brokenChat, "utf8"), "{invalid");
	const identity = fs.statSync(chatFile).ino;
	assert.equal(resetRetiredModelSelections(), 1);
	assert.equal(fs.statSync(chatFile).ino, identity);
});
