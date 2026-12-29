import { clearOpeningPrompt, OPENING_PROMPT_FAILURE, stashOpeningPrompt } from "./opening-prompt";
import type { ChatSettings } from "@/src/core";
import { ClipboardImageDraft } from "./clipboard-images";

export class OpeningImagesPreparing extends Error {
	constructor() {
		super("An attached photo is still being prepared. Try again in a moment. Your input has been kept.");
	}
}

export type OpeningAttachments = readonly File[] | ClipboardImageDraft;

interface SessionCreation {
	settings?: ChatSettings;
	title: string;
	/** practice, or a plugin session kind's full id (stage C). */
	kind?: "practice" | `${string}:${string}`;
	graphContext?: { propositions: readonly { id: string; name: string; statement: string }[] };
}

/** Per source-composer instance. Retain a successful creation if storage
 * fails, so an unchanged retry does not create another empty session.
 * Changed text/context/settings is a different start, not a stale title.
 */
export class SessionStarter {
	private created?: { identity: string; id: string };

	async start(body: SessionCreation, fetchLike: typeof fetch, settingsIdentity?: string, attachments: OpeningAttachments = [], signal?: AbortSignal): Promise<string> {
		signal?.throwIfAborted();
		// A picker reserves queue slots before normalization. Don't create a
		// session until its immutable opening contents are ready to hand over.
		let draft: ClipboardImageDraft;
		if (attachments instanceof ClipboardImageDraft) {
			draft = attachments;
		} else {
			draft = new ClipboardImageDraft();
			if (attachments.length) draft.add(attachments);
		}
		const imageDraft = draft.images.length ? draft : undefined;
		if (!body.title.trim() && !imageDraft) throw new Error(OPENING_PROMPT_FAILURE);
		if (imageDraft?.images.some(image => image.picked && !image.prepared)) throw new OpeningImagesPreparing();
		const identity = JSON.stringify([body, settingsIdentity]);
		if (this.created?.identity !== identity) {
			if (this.created) clearOpeningPrompt(this.created.id);
			this.created = undefined;
			const res = await fetchLike("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				signal,
			});
			if (!res.ok) throw new Error(OPENING_PROMPT_FAILURE);
			const result = await res.json() as { id?: unknown };
			// The server may finish creation after the caller has left. It no
			// longer owns a handoff, even if the late response was successful.
			signal?.throwIfAborted();
			if (typeof result.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(result.id)) throw new Error(OPENING_PROMPT_FAILURE);
			this.created = { identity, id: result.id };
		}
		// The source is locked during creation and detaches this queue only
		// after storage succeeds. No image bytes go into sessionStorage.
		if (!stashOpeningPrompt(this.created.id, body.title, false, imageDraft)) throw new Error(OPENING_PROMPT_FAILURE);
		return `/chat/${this.created.id}`;
	}
}
