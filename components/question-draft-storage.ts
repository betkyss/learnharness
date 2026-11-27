import { CONFIDENCE_STOPS, type QuestionDraft } from "@/src/core";

const PREFIX = "lh.question-draft.v1:";
const STORAGE_TYPES = ["localStorage", "sessionStorage"] as const;
function storage(type: (typeof STORAGE_TYPES)[number]): Storage | undefined {
	try { return typeof window === "undefined" ? undefined : window[type]; } catch { return undefined; }
}
const keyOf = (chatId: string) => PREFIX + encodeURIComponent(chatId);

function readStoredQuestionDraft(store: Storage, chatId: string, pendingKey: string | undefined): QuestionDraft | undefined {
	try {
		const raw = store.getItem(keyOf(chatId));
		if (!raw) return;
		const saved = JSON.parse(raw);
		if (!pendingKey || saved.key !== pendingKey) { store.removeItem(keyOf(chatId)); return; }
		const draft: QuestionDraft = {};
		if (typeof saved.readingThinking === "string") draft.readingThinking = saved.readingThinking;
		const form = saved.form;
		if (form && [form.thinking, form.other, form.text].every((v) => typeof v === "string") &&
			Number.isInteger(form.confidenceIndex) && form.confidenceIndex >= 0 && form.confidenceIndex < CONFIDENCE_STOPS.length &&
			Array.isArray(form.selection?.selected) && form.selection.selected.every((i: unknown) => Number.isInteger(i) && (i as number) >= 0) &&
			typeof form.selection.otherSelected === "boolean" && typeof form.selection.dontKnow === "boolean") {
			draft.form = { ...form, selection: { ...form.selection, selected: new Set<number>(form.selection.selected) } };
		}
		return draft;
	} catch { try { store.removeItem(keyOf(chatId)); } catch {} return; }
}

/** One current question per chat. Fall back to drafts written by older builds in this tab. */
export function readQuestionDraft(chatId: string, pendingKey: string | undefined): QuestionDraft | undefined {
	for (const type of STORAGE_TYPES) {
		const store = storage(type);
		const draft = store && readStoredQuestionDraft(store, chatId, pendingKey);
		if (draft) return draft;
	}
}

export function writeQuestionDraft(chatId: string, key: string, draft: QuestionDraft): void {
	const store = storage("localStorage") ?? storage("sessionStorage");
	try { store?.setItem(keyOf(chatId), JSON.stringify({ key, ...draft, form: draft.form ? { ...draft.form, selection: { ...draft.form.selection, selected: [...draft.form.selection.selected] } } : undefined })); } catch {}
}

export function retainQuestionDraft(chatId: string, pendingKey: string | undefined): void {
	for (const type of STORAGE_TYPES) {
		const store = storage(type);
		if (store) readStoredQuestionDraft(store, chatId, pendingKey);
	}
}

export function clearChatQuestionDraft(chatId: string): void {
	for (const type of STORAGE_TYPES) {
		try { storage(type)?.removeItem(keyOf(chatId)); } catch {}
	}
}
