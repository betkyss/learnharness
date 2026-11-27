import assert from "node:assert/strict";
import { test } from "node:test";
import { chatTextDraftKey, clearChatTextDrafts, clearTextDraft, openingTextDraftKey, readTextDraft, transferOpeningTextDraft, writeTextDraft } from "../components/text-draft-storage";

test("draft channels stay separate and acknowledging an older message preserves newer edits", () => {
	const entries = new Map<string, string>();
	const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
	const storage = {
		get length() { return entries.size; },
		key: (i: number) => [...entries.keys()][i] ?? null,
		getItem: (key: string) => entries.get(key) ?? null,
		setItem: (key: string, value: string) => entries.set(key, value),
		removeItem: (key: string) => entries.delete(key),
	};
	Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: storage } });
	try {
		const opening = openingTextDraftKey("teach");
		const message = chatTextDraftKey("chat:a", "message");
		const practice = chatTextDraftKey("chat:a", "practice", "problem-1");
		const other = chatTextDraftKey("chat:a:2", "message");
		writeTextDraft(opening, "First message");
		transferOpeningTextDraft(opening, "chat:a", "First message");
		assert.equal(readTextDraft(opening), "");
		assert.equal(readTextDraft(message), "First message");
		writeTextDraft(message, "Newer edit");
		clearTextDraft(message, "First message");
		assert.equal(readTextDraft(message), "Newer edit");
		writeTextDraft(practice, "Work in progress");
		writeTextDraft(other, "Different conversation");
		assert.equal(readTextDraft(chatTextDraftKey("chat:a", "practice", "problem-2")), "");
		clearTextDraft(message, "Newer edit");
		assert.equal(readTextDraft(message), "");
		assert.equal(readTextDraft(practice), "Work in progress");
		clearChatTextDrafts("chat:a");
		assert.equal(readTextDraft(practice), "");
		assert.equal(readTextDraft(other), "Different conversation");
	} finally {
		if (previous) Object.defineProperty(globalThis, "window", previous);
		else Reflect.deleteProperty(globalThis, "window");
	}
});
