"use client";

import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { serializeCitation, withCitationComment } from "@/src/core";
import { AnchoredPopover } from "./anchored-popover";
import { useInteractionLayers, type CloseOutcome } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { CitationCommentEditor, commentDismissalOutcome, type CommentDismissal } from "./citation-comment-editor";
import type { CitationEditTarget } from "./citation-actions";
import { highlightRange } from "./citation-source";
import { PATH_SOURCE_ATTRIBUTE } from "./path-input-dom";
import { UPDATE_CITATION_EVENT, type UpdateCitationDetail } from "./path-input";
import { resolveCitationRange } from "./selection-text";

/** The comment popover for one composer citation: anchored to the cited
 *  tutor text (highlighted while open), else to the chip. */
export function CitationCommentPopover({ target, transcript, composer, onClose, onSend }: {
	target: CitationEditTarget;
	transcript: HTMLElement | null;
	composer: () => HTMLElement | null;
	onClose: () => void;
	/** Save-and-send: the composer's own send, run after the link updates. */
	onSend: () => void;
}) {
	const controller = useInteractionLayers();
	const anchorRef = useRef<HTMLElement | null>(null);
	const draftRef = useRef<string | null>(null);
	const { citation } = target;

	const sourceRange = () => (transcript ? resolveCitationRange(transcript, citation.messageId, citation) : null);
	// A fresh or edited chip belongs to one exact field, even when the caller's
	// default composer changes while the editor is open.
	const input = () => target.input ?? composer();
	const chipHost = () => {
		const root = input();
		if (target.host?.isConnected && root?.contains(target.host)) return target.host;
		return Array.from(root?.querySelectorAll<HTMLElement>(`[${PATH_SOURCE_ATTRIBUTE}]`) ?? [])
			.find(host => host.getAttribute(PATH_SOURCE_ATTRIBUTE) === target.link) ?? null;
	};
	anchorRef.current = chipHost() ?? input();

	const update = (source: string | null, root = input(), restoreCaret = false) => {
		if (!root?.isConnected) return;
		const detail: UpdateCitationDetail = {
			start: target.start,
			end: target.start + target.link.length,
			previous: target.link,
			source,
			restoreCaret,
			...(source === null && target.fresh ? { spaceBefore: target.fresh.spaceBefore, spaceAfter: target.fresh.spaceAfter } : {}),
		};
		const View = root.ownerDocument.defaultView;
		root.dispatchEvent(new (View?.CustomEvent ?? CustomEvent)(UPDATE_CITATION_EVENT, { detail }));
	};
	const save = (comment: string, andSend: boolean, explicit = true) => {
		const root = input();
		const next = serializeCitation(withCitationComment(citation, comment));
		if (explicit && !andSend) {
			// Retire the popup's focus ownership and focus-out listener before
			// restoring the caret. Native typing can then continue immediately.
			flushSync(onClose);
			const restoreCaret = root === target.input && isInteractionScopeEligible(root, controller);
			if (next !== target.link || restoreCaret) update(next, root, restoreCaret);
			return;
		}
		if (next !== target.link) update(next, root);
		if (andSend) {
			// The composer's send also checks scope. It must see the saved link
			// after this popup has released ownership, without returning focus.
			flushSync(onClose);
			if (isInteractionScopeEligible(root, controller)) onSend();
		} else onClose();
	};
	const cancel = () => {
		if (target.fresh) update(null); // a just-cited chip leaves with its spaces
		onClose();
	};
	const dismiss = (reason: CommentDismissal): CloseOutcome => {
		const outcome = commentDismissalOutcome({ reason, draft: draftRef.current, saved: citation.comment });
		if (outcome === "keep-open") return "handled-without-close";
		if (outcome === "commit") save(draftRef.current!, false, false);
		else if (reason === "escape") cancel();
		else onClose();
		return "closed";
	};
	// The cited words stay highlighted while the comment is being written.
	useEffect(() => {
		const range = sourceRange();
		return range ? highlightRange("lh-citation-comment", range) : undefined;
	}, [transcript, target]);

	const getAnchorRect = () => {
		const lines = sourceRange()?.getClientRects();
		const last = lines && lines.length > 0 ? lines[lines.length - 1]! : null;
		return last ?? chipHost()?.getBoundingClientRect() ?? null;
	};

	return (
		<AnchoredPopover testid="citation-comment-popover" title="Edit citation comment" anchorRef={anchorRef}
			getAnchorRect={getAnchorRect} legacyPlacement outsideAnchor className="w-80 rounded-xl border lh-menu-surface p-2 text-sm shadow-xl"
			onFocusOut={() => dismiss("focus-out")} onClose={reason => dismiss(reason === "escape" ? "escape" : "outside")}>
			<CitationCommentEditor
				initial={citation.comment}
				onDraftChange={(draft) => { draftRef.current = draft; }}
				onSave={save}
				onCancel={cancel}
			/>
		</AnchoredPopover>
	);
}
