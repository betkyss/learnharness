"use client";

import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { XIcon } from "lucide-react";
import { claimClipboardImages, ClipboardImageDraft, type ClipboardImage, type LearnerImageChannel } from "./clipboard-images";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { useSessionMermaid } from "./session-overlay";

/** Bind the eligible editor and previews to its submission’s shared queue. */
export function useLearnerImageClipboard(enabled: boolean, owner?: ClipboardImageDraft, channel: LearnerImageChannel = "content") {
	const controller = useOptionalInteractionLayers();
	const [local] = useState(() => new ClipboardImageDraft());
	const draft = owner ?? local;
	useSyncExternalStore(draft.subscribe, draft.getSnapshot, () => 0);
	return {
		images: draft.images.filter(image => image.channel === channel),
		notice: draft.noticeChannel === channel ? draft.notice : "",
		capture: () => draft.capture(),
		addPicked: (files: Iterable<File>) => draft.addPicked(files),
		restoreOpening: (images: Parameters<ClipboardImageDraft["restoreOpening"]>[0]) => draft.restoreOpening(images),
		remove: (id: number) => draft.remove(new Set([id])),
		onPasteImages(event: ClipboardEvent) {
			if (enabled && isInteractionScopeEligible(event.currentTarget as HTMLElement, controller)) {
				claimClipboardImages(event, files => draft.add(files, channel));
			}
		},
	};
}

function ClipboardThumbnail({ image, label, remove }: { image: ClipboardImage; label: string; remove(): void }) {
	const preview = useSessionMermaid()?.openImage;
	const [url, setUrl] = useState("");
	useLayoutEffect(() => {
		if (!image.file) { setUrl(""); return; }
		const next = URL.createObjectURL(image.file);
		setUrl(next);
		return () => URL.revokeObjectURL(next);
	}, [image.file]);
	const src = image.prepared ? `data:${image.prepared.mimeType};base64,${image.prepared.data}` : url;
	// eslint-disable-next-line @next/next/no-img-element -- An unsent local image is only available in this browser.
	const thumbnail = src && <img src={src} alt={label} className="size-full object-contain" draggable={false} />;
	return <li className="relative size-12 shrink-0 overflow-hidden rounded-lg border bg-background">
		{preview ? <button type="button" className="block size-full cursor-zoom-in" aria-label={`Preview ${label}`} onClick={event => {
			const image = event.currentTarget.querySelector("img");
			if (image?.naturalWidth && image.naturalHeight) preview({ src, width: image.naturalWidth, height: image.naturalHeight });
		}}>{thumbnail}</button> : thumbnail}
		<button type="button" aria-label={`Remove ${label}`} onClick={remove}
			className="absolute top-0.5 right-0.5 grid size-6 place-items-center rounded-md border bg-card hover:bg-accent">
			<XIcon className="size-3.5" aria-hidden="true" />
		</button>
	</li>;
}

export type LearnerImageClipboard = ReturnType<typeof useLearnerImageClipboard>;

export function LearnerImageStrip({ clipboard }: { clipboard: LearnerImageClipboard }) {
	return <>
		{clipboard.images.length > 0 && <ul aria-label="Images to send" data-testid="pending-images" className="flex min-w-0 gap-2 overflow-x-auto px-2 pt-2 pb-1">
			{clipboard.images.map((image, index) => <ClipboardThumbnail key={image.id} image={image} label={image.name || `pasted image ${index + 1}`} remove={() => clipboard.remove(image.id)} />)}
		</ul>}
		{clipboard.notice && <p role="status" className="px-2 pt-1 text-xs text-muted-foreground">{clipboard.notice}</p>}
	</>;
}
