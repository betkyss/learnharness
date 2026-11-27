const PREFIX = "lh.text-draft.v1:";

type ChatDraftField = "message" | "practice" | "plugin-practice" | "plugin-thinking" | "plugin-reading";

const chatPrefix = (chatId: string) => `${PREFIX}chat:${encodeURIComponent(chatId)}:`;

export function chatTextDraftKey(chatId: string, field: ChatDraftField, occurrence = ""): string {
	return `${chatPrefix(chatId)}${field}:${encodeURIComponent(occurrence)}`;
}

export function openingTextDraftKey(place: "home" | "teach" | "practice"): string {
	return `${PREFIX}opening:${place}`;
}

export function readTextDraft(key: string): string {
	try { return window.localStorage.getItem(key) ?? ""; } catch { return ""; }
}

export function writeTextDraft(key: string, value: string): boolean {
	try {
		if (value) window.localStorage.setItem(key, value);
		else window.localStorage.removeItem(key);
		return true;
	} catch { return false; }
}

/** An acknowledgment may arrive while a different tab or view owns the field. */
export function clearTextDraft(key: string, expected: string): void {
	if (readTextDraft(key) === expected) writeTextDraft(key, "");
}

export function transferOpeningTextDraft(sourceKey: string, chatId: string, value: string): void {
	if (value && writeTextDraft(chatTextDraftKey(chatId, "message"), value)) clearTextDraft(sourceKey, value);
}

export function clearChatTextDrafts(chatId: string): void {
	try {
		const store = window.localStorage;
		const prefix = chatPrefix(chatId);
		for (let i = store.length - 1; i >= 0; i--) {
			const key = store.key(i);
			if (key?.startsWith(prefix)) store.removeItem(key);
		}
	} catch {}
}
