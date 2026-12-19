import { isSubmissionImageMimeType } from "@/src/core";
import { MAX_IMPORT_BODY_BYTES } from "@/lib/notes-import-limits";
import type { ImageContent } from "@earendil-works/pi-ai";
import { MAX_MOBILE_ATTACH_IMAGES, normalizeImageFile } from "./mobile-image-attachments";
import { encodeClipboardImages, type CaptureClipboardSubmission } from "./plugin-submission-adapters";

/** Clipboard files and items can expose the same native file through separate
 * JS wrappers. Keep one copy across the two lists and preserve repeats within
 * a list when the learner actually copied the same image more than once. */
export function claimClipboardImages(event: ClipboardEvent, receive?: (files: File[]) => void): boolean {
	const transfer = event.clipboardData;
	if (!receive || event.defaultPrevented || !transfer) return false;
	const files = Array.from(transfer.files ?? []).filter(file => file.type.startsWith("image/"));
	const key = (file: File) => JSON.stringify([file.name, file.size, file.type]);
	const remainingMatches = new Map<string, number>();
	for (const file of files) {
		const signature = key(file);
		remainingMatches.set(signature, (remainingMatches.get(signature) ?? 0) + 1);
	}
	for (const item of Array.from(transfer.items ?? [])) {
		if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
		let file = item.getAsFile();
		if (!file) continue;
		if (!file.type) file = new File([file], file.name, { type: item.type, lastModified: file.lastModified });
		const signature = key(file);
		const matches = remainingMatches.get(signature) ?? 0;
		if (matches) remainingMatches.set(signature, matches - 1);
		else files.push(file);
	}
	if (!files.length) return false;
	event.preventDefault();
	receive(files);
	return true;
}

export type LearnerImageChannel = "content" | "readingThinking";
export type ClipboardImage = {
	id: number;
	name: string;
	channel: LearnerImageChannel;
	file?: File;
	picked?: true;
	prepared?: ImageContent;
};

/** A submission owns one ordered, in-memory queue. Question editors share
 * its capacity but display/encode their own channels. Picker conversions
 * reserve their slots synchronously, including across concurrent batches. */
export class ClipboardImageDraft {
	images: readonly ClipboardImage[] = [];
	notice = "";
	noticeChannel: LearnerImageChannel = "content";
	private nextId = 0;
	private hiddenIds?: ReadonlySet<number>;

	// Preview only: keep the original queue, capacity, and opening handoff
	// intact until ACK. Linked editors see the same preview for this draft.
	get visibleImages(): readonly ClipboardImage[] {
		const hidden = this.hiddenIds;
		return hidden ? this.images.filter(image => !hidden.has(image.id)) : this.images;
	}

	add(files: readonly File[], channel: LearnerImageChannel = "content") {
		const next = [...this.images];
		// Check encoded size (not just original file size); the final JSON
		// request including every channel is checked at the transport.
		const encodedSize = (file?: File) => file ? 4 * Math.ceil(file.size / 3) : 0;
		let size = next.reduce((sum, image) => sum + (image.prepared?.data.length ?? (image.picked ? 0 : encodedSize(image.file))), 0);
		const notices = new Set<string>();
		for (const file of files) {
			if (!file.size || !isSubmissionImageMimeType(file.type)) notices.add("Paste a PNG, JPEG, WebP, or GIF image.");
			else if (next.length >= MAX_MOBILE_ATTACH_IMAGES) notices.add(imageCountNotice);
			else if (size + encodedSize(file) >= MAX_IMPORT_BODY_BYTES) notices.add("The images are too large to submit together. Remove an image or paste a smaller one.");
			else {
				next.push({ id: ++this.nextId, name: file.name, file, channel });
				size += encodedSize(file);
			}
		}
		this.images = next;
		this.notice = [...notices].join(" ");
		this.noticeChannel = channel;
	}

	async addPicked(files: Iterable<File>, onChange?: () => void) {
		const batch = Array.from(files);
		if (!batch.length) return;
		const room = Math.max(0, MAX_MOBILE_ATTACH_IMAGES - this.images.length);
		const reserved = batch.slice(0, room).map(file => ({ id: ++this.nextId, name: file.name || "image", file, channel: "content" as const, picked: true as const }));
		this.images = [...this.images, ...reserved];
		this.notice = batch.length > room ? imageCountNotice : "";
		this.noticeChannel = "content";
		onChange?.();
		for (const item of reserved) {
			try {
				const prepared = await normalizeImageFile(item.file);
				if (!this.images.includes(item)) continue;
				this.images = this.images.map(image => image === item ? { ...item, file: undefined, prepared } : image);
			} catch (error) {
				if (!this.images.includes(item)) continue;
				this.images = this.images.filter(image => image !== item);
				this.notice = error instanceof Error ? error.message : `Could not attach ${item.name}.`;
				this.noticeChannel = item.channel;
			}
			onChange?.();
		}
	}

	restoreOpening(images: readonly ImageContent[]) {
		if (!images.length) return;
		const room = Math.max(0, MAX_MOBILE_ATTACH_IMAGES - this.images.length);
		this.images = [...images.slice(0, room).map((prepared, index) => ({ id: ++this.nextId, name: `image-${index + 1}`, channel: "content" as const, prepared })), ...this.images];
		if (images.length > room) {
			this.notice = imageCountNotice;
			this.noticeChannel = "content";
		}
	}

	remove(ids: ReadonlySet<number>) {
		const next = this.images.filter(image => !ids.has(image.id));
		if (next.length === this.images.length) return;
		this.images = next;
		this.notice = "";
	}

	capture(onChange?: () => void): ReturnType<CaptureClipboardSubmission> {
		const captured = this.images;
		const ids = new Set(captured.map(image => image.id));
		return {
			async encode(signal, channel = "content") {
				const images: ImageContent[] = [];
				for (const image of captured) {
					if (image.channel !== channel) continue;
					signal.throwIfAborted();
					if (image.prepared) images.push(image.prepared);
					else if (image.picked) throw new Error("An attached photo is still being prepared. Try again in a moment. Your input has been kept.");
					else if (image.file) images.push(...await encodeClipboardImages([image.file], signal));
				}
				return images;
			},
			hide: () => {
				if (!ids.size || this.hiddenIds === ids) return;
				this.hiddenIds = ids;
				onChange?.();
			},
			restore: () => {
				if (this.hiddenIds !== ids) return;
				this.hiddenIds = undefined;
				onChange?.();
			},
			accepted: () => {
				this.remove(ids);
				if (this.hiddenIds === ids) this.hiddenIds = undefined;
				onChange?.();
			},
		};
	}
}

const imageCountNotice = `Up to ${MAX_MOBILE_ATTACH_IMAGES} images per submission.`;
