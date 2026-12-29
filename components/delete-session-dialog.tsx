"use client";

import { clearChatQuestionDraft } from "./question-draft-storage";
import { clearChatTextDrafts } from "./text-draft-storage";
import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { HostDialog } from "@/components/host-dialog";
import type { ChatDeleteMode, ChatListItem, FolderDeletionScope } from "@/src/core";
import type { ChatRecordView } from "@/components/session-kind-catalog";

/** The graph-traces checkbox copy (owner, 2026-09-24 flow rework — was
 *  the purge option's body in the two-button design): the
 *  graph-touching consequence says so, shared-topic survival included.
 *  Exported pure for render pins: the copy is design, not implementation. */
export const TRACES_COPY = {
	testid: "delete-traces",
	checkbox: "delete-traces-checkbox",
	title: "Also remove its graph traces",
	body: "This session’s topics, links, and events leave the graph too. Topics other sessions or imported notes also cover survive; topics only this session created are removed entirely.",
};

export interface DeleteDialogCopy {
	label: string;
	testid: string;
	heading: string;
	body: string;
	traces: { title: string; body: string } | null;
	sessions?: Pick<ChatListItem, "id" | "title">[];
}

export const SESSION_DELETE_COPY: DeleteDialogCopy = {
	label: "Delete session",
	testid: "delete-session-dialog",
	heading: "Delete this session and its messages?",
	body: "This permanently removes the session — its messages, background jobs, and extraction records. Everything it added to the graph stays unless you check below. This cannot be undone.",
	traces: TRACES_COPY,
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The folder Delete's wording (owner, 2026-11-18): the session dialog's
 *  shape, plural, saying what goes and where notes move. */
export function folderDeleteCopy(input: { sessions: number; noRecord?: number; subfolders: number; notes: number; parentName: string | null }): DeleteDialogCopy {
	const what = [count(input.sessions, "session", "sessions"), ...(input.subfolders ? [count(input.subfolders, "subfolder", "subfolders")] : [])].join(" and ");
	const notes = input.notes
		? ` ${count(input.notes, "imported notes file", "imported notes files")} inside ${input.notes === 1 ? "moves" : "move"} to ${input.parentName === null ? "the top level" : `“${input.parentName}”`}.`
		: "";
	const allWithoutRecord = input.noRecord === input.sessions;
	const records = allWithoutRecord ? "messages and background jobs" : "messages, background jobs, and extraction records";
	const graphNote = allWithoutRecord ? "" : " The graph and related plugin records keep these sessions’ contributions unless you check below.";
	return {
		label: "Delete folder",
		testid: "delete-folder-dialog",
		heading: "Delete folder?",
		body: `This permanently removes the folder and the ${what} inside — the sessions’ ${records}.${graphNote}${notes} This cannot be undone.`,
		traces: allWithoutRecord ? null : {
			title: "Also remove their traces from the graph and plugin records",
			body: "Plugins remove what these sessions added to their records. The graph loses these sessions’ links, events, and unique topics. Topics shared with other sessions or imported notes stay.",
		},
	};
}

/** What the dialog offers for a session's record (stage C, owner C4/q52):
 *  the graph keeps its exact copy; a plugin record that declares purge gets
 *  the same checkbox in its own words; an unavailable record shows it
 *  disabled with the reason; a record without purge (or no record —
 *  practice) offers nothing. Pure, for render pins. */
export interface DeletionChoice {
	intro: string;
	traces: { title: string; body: string; disabled: boolean } | null;
}
export function deletionChoice(record: ChatRecordView): DeletionChoice {
	const removes = "This permanently removes the session — its messages, background jobs, and extraction records.";
	switch (record.status) {
		case "graph":
			return { intro: `${removes} Everything it added to the graph stays unless you check below. This cannot be undone.`, traces: { title: TRACES_COPY.title, body: TRACES_COPY.body, disabled: false } };
		case "none":
			return { intro: "This permanently removes the session — its messages and background jobs. This cannot be undone.", traces: null };
		case "plugin":
			return record.record.purge
				? { intro: `${removes} Everything it added to ${record.record.label} stays unless you check below. This cannot be undone.`,
					traces: { title: `Also remove its ${record.record.label} traces`, body: `${record.record.pluginName} removes what this session added to ${record.record.label}.`, disabled: false } }
				: { intro: `${removes} Everything it added to ${record.record.label} stays. This cannot be undone.`, traces: null };
		case "unavailable":
			return { intro: `${removes} Its record stays as it is. This cannot be undone.`,
				traces: { title: "Also remove its traces", body: "Unavailable while the plugin that owns this session's record is disabled or not installed.", disabled: true } };
	}
}

/**
 * Session deletion (wave 6 chunk A; owner flow rework 2026-09-24) — THE
 * destructive-confirmation surface, portaled z-50 like the setup dialog,
 * now in the node dialog's shape (the two must read as one design):
 *
 *   - red title "Delete session?" in the abort-turn look (owner, 2026-10-13
 *     polish: text-sm font-semibold JetBrains Mono via the UI default —
 *     the serif display title is gone); the session name has a short
 *     preview with an expandable full title for long names;
 *   - ONE unchecked-by-default checkbox "Also remove its graph traces"
 *     (unchecked = preserve: the session record, its jobs, and its
 *     extraction bookkeeping die; the graph keeps every contribution.
 *     checked = purge: the session's ledger traces go too);
 *   - a bottom row Cancel + destructive-red Delete, exactly the node
 *     dialog's pair.
 *
 * Retryable failures render honestly with a Try-again: 409 turn_in_flight /
 * jobs_running ("wait for running work") and 503 extraction_winding_down
 * ("in a moment") both clear on their own — the server's error line is
 * already written for the user; we show it verbatim. Try-again is just
 * Delete pressed again — the mode re-derives from the checkbox.
 */
export function DeleteSessionDialog({
	chat,
	record = { status: "graph" },
	onClose,
	onDeleted,
}: {
	/** The session up for deletion; null = closed. */
	chat: Pick<ChatListItem, "id" | "title"> | null;
	/** What the session extracts into, from the client kind catalog. */
	record?: ChatRecordView;
	onClose: () => void;
	/** Success path — the sidebar owns navigation + list patching. */
	onDeleted: (id: string, mode: ChatDeleteMode, graphRevision: number) => void;
}) {
	const [traces, setTraces] = useState(false);
	const [busy, setBusy] = useState(false);
	const [stopping, setStopping] = useState(false);
	// Retry IS pressing Delete again: the mode always derives from the
	// checkbox's current state (a toggle between failure and retry is a
	// change of intent, honored as such — the checkbox is disabled while
	// busy, so no mid-flight switches).
	const [failure, setFailure] = useState<{ code: string; error: string } | null>(null);

	// Fresh state per session: closing resets, opening a new chat starts clean.
	useEffect(() => {
		if (!chat) {
			setTraces(false);
			setBusy(false);
			setStopping(false);
			setFailure(null);
		}
	}, [chat]);

	const choice = deletionChoice(record);
	const run = async () => {
		if (!chat || busy || stopping) return;
		const mode: ChatDeleteMode = traces && choice.traces && !choice.traces.disabled ? "purge" : "preserve";
		setBusy(true);
		setFailure(null);
		try {
			const res = await fetch(`/api/chats/${chat.id}?mode=${mode}`, { method: "DELETE" });
			const body = (await res.json().catch(() => ({}))) as {
				ok?: boolean;
				error?: string;
				code?: string;
				graphRevision?: number;
			};
			if (!res.ok) {
				// 409 (turn/jobs running) and 503 (extraction winding down) are
				// both retryable — keep the dialog open, show a clear inline message.
				const code = body.code ?? (res.status === 409 ? "turn_in_flight" : "error");
				const fallback = res.status === 409
					? "This session is currently busy — stop the active turn or wait for it to finish, then try again."
					: `Delete failed (${res.status})`;
				setFailure({ code, error: body.error ?? fallback });
				setBusy(false);
				return;
			}
			clearChatQuestionDraft(chat.id);
			clearChatTextDrafts(chat.id);
			onDeleted(chat.id, mode, body.graphRevision ?? 0);
		} catch {
			setFailure({ code: "network", error: "Delete failed — network error. Try again." });
			setBusy(false);
		}
	};

	const stopActiveTurn = async () => {
		if (!chat || busy || stopping) return;
		setStopping(true);
		try {
			const res = await fetch("/api/activity/abort", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ kind: "turn", id: chat.id }),
			});
			if (res.ok || res.status === 409) {
				setFailure({
					code: "turn_stopped",
					error: res.ok
						? "Active turn stopped — wait a moment for it to settle, then press Try again."
						: "No active turn is running anymore — press Try again to delete.",
				});
			} else {
				setFailure({
					code: "turn_in_flight",
					error: "Could not stop the active turn — wait for it to finish, then try again.",
				});
			}
		} catch {
			setFailure({
				code: "turn_in_flight",
				error: "Network error while stopping the active turn. Try again.",
			});
		} finally {
			setStopping(false);
		}
	};

	if (!chat) return null;

	return <DeleteSessionBody
				chat={chat}
				choice={choice}
				traces={traces}
				busy={busy}
				stopping={stopping}
				failure={failure}
				onTraces={(next) => setTraces(next)}
				onClose={onClose}
				onRun={() => void run()}
				onStopTurn={() => void stopActiveTurn()}
				renderFrame={(frame) => <HostDialog open frame={frame} onClose={() => {
					if (busy || stopping) return "blocked";
					onClose(); return "closed";
				}} backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}>{frame.props.children}</HostDialog>}
			/>;
}

/** The dialog's pure body — exported for SSR pins (the settings-dialog /
 *  node-dialog body pattern). The wrapper owns state + effects + portal. */
export function DeleteSessionBody({
	chat,
	traces,
	busy,
	stopping = false,
	failure,
	onTraces,
	onClose,
	onRun,
	onStopTurn,
	renderFrame,
	copy = SESSION_DELETE_COPY,
	choice = { intro: copy.body, traces: copy.traces ? { ...copy.traces, disabled: false } : null },
}: {
	chat: Pick<ChatListItem, "id" | "title">;
	choice?: DeletionChoice;
	/** The traces checkbox — unchecked by default (preserve). */
	traces: boolean;
	busy: boolean;
	stopping?: boolean;
	failure: { code: string; error: string } | null;
	onTraces: (next: boolean) => void;
	onClose: () => void;
	onRun: () => void;
	onStopTurn?: () => void;
	renderFrame?: (frame: ReactElement<{ children: ReactNode }>) => ReactNode;
	/** The wording; the folder Delete reuses this exact surface. */
	copy?: DeleteDialogCopy;
}) {
	const disabled = busy || stopping;
	const frame = (
		<div
			role="dialog"
			aria-modal="true"
			aria-label={copy.label}
			data-testid={copy.testid}
			onClick={(e) => e.stopPropagation()}
			className="lh-confirm w-[32rem] max-w-[calc(100vw-2rem)] rounded-xl border lh-menu-surface p-5 shadow-xl"
		>
			<h2 className="text-sm font-semibold text-destructive">{copy.heading}</h2>
			<div className="lh-confirm-body">
				<p className="mt-2 text-sm text-muted-foreground">{choice.intro}</p>
				{choice.traces && (
					<label
						data-testid={TRACES_COPY.testid}
						className={"mt-4 flex items-start gap-2.5 rounded-lg border border-border/60 px-4 py-3 " + (choice.traces.disabled ? "opacity-60" : "cursor-pointer")}
					>
						<input
							type="checkbox"
							data-testid={TRACES_COPY.checkbox}
							checked={traces && !choice.traces.disabled}
							onChange={(e) => onTraces(e.target.checked)}
							disabled={disabled || choice.traces.disabled}
							className="mt-0.5 size-4 shrink-0 accent-primary"
						/>
						<span className="min-w-0">
							<span className="block text-sm text-foreground">{choice.traces.title}</span>
							<span className="mt-1 block text-xs text-muted-foreground">{choice.traces.body}</span>
						</span>
					</label>
				)}
				<div className="mt-3" data-testid="session-title-preview">
					<p className="line-clamp-2 text-sm text-foreground">{chat.title}</p>
					{chat.title.length > 100 && (
						<details className="mt-1 text-sm">
							<summary className="cursor-pointer text-xs text-muted-foreground">Show full title</summary>
							<p data-testid="session-name-code" className="mt-2 whitespace-pre-wrap break-words">{chat.title}</p>
						</details>
					)}
					{copy.sessions && (
						<ul aria-label="Sessions in this folder" className="mt-2 list-disc space-y-1 pl-5 text-sm">
							{copy.sessions.map(session => <li key={session.id} className="break-words">{session.title}</li>)}
						</ul>
					)}
				</div>
				{failure && (
					<div
						role="alert"
						data-testid="delete-failure"
						className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-sm border border-border/60 px-3 py-2 text-xs"
					>
						<span className="min-w-0 flex-1 text-foreground">{failure.error}</span>
						<span className="flex shrink-0 flex-wrap items-center gap-2">
							{failure.code === "turn_in_flight" && onStopTurn && (
								<button
									type="button"
									data-testid="delete-stop-turn"
									onClick={onStopTurn}
									disabled={disabled}
									className="rounded-sm border border-border px-2.5 py-1 max-md:min-h-9 text-xs text-foreground transition-colors hover:bg-row-hover disabled:opacity-40"
								>
									{stopping ? "Stopping…" : "Stop active turn"}
								</button>
							)}
							<button
								type="button"
								data-testid="delete-retry"
								onClick={onRun}
								disabled={disabled}
								className="max-md:min-h-9 max-md:px-2 text-xs text-foreground underline-offset-2 hover:underline disabled:opacity-40"
							>
								Try again
							</button>
						</span>
					</div>
				)}
			</div>
			{/* The node dialog's exact bottom row: quiet Cancel, destructive
			    red Delete (border + text, fill on hover — the app's
			    established destructive pair). */}
			<div className="lh-confirm-actions mt-4 flex justify-end gap-2">
				<button
					type="button"
					data-testid="delete-cancel"
					onClick={onClose}
					disabled={disabled}
					className="rounded-sm px-3 py-1.5 max-md:min-h-10 max-md:px-4 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
				>
					Cancel
				</button>
				<button
					type="button"
					data-testid="delete-confirm"
					onClick={onRun}
					disabled={disabled}
					className="rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 max-md:min-h-10 max-md:px-4 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40"
				>
					{busy ? "Deleting…" : "Delete"}
				</button>
			</div>
		</div>
	);
	return renderFrame ? renderFrame(frame) : frame;
}
/** The sidebar's folder Delete, on the session dialog's surface: the same
 *  unchecked traces box, the same retryable-failure line. */
export function DeleteFolderDialog({
	folder,
	onClose,
	onDeleted,
	onStale,
}: {
	folder: { id: string; name: string; copy: DeleteDialogCopy; scope: FolderDeletionScope } | null;
	onStale: (message: string) => void;
	onClose: () => void;
	onDeleted: (result: { deletedChatIds: string[]; graphRevision: number }) => void;
}) {
	const [traces, setTraces] = useState(false);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<{ code: string; error: string } | null>(null);
	useEffect(() => {
		if (!folder) {
			setTraces(false);
			setBusy(false);
			setFailure(null);
		}
	}, [folder]);

	const run = async () => {
		if (!folder || busy) return;
		const mode: ChatDeleteMode = traces && folder.copy.traces ? "purge" : "preserve";
		setBusy(true);
		setFailure(null);
		try {
			const res = await fetch(`/api/graph/sources/folders/${encodeURIComponent(folder.id)}?mode=${mode}`, {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(folder.scope),
			});
			const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string; graphRevision?: number; deletedChatIds?: string[] };
			if (body.code === "folder_scope_changed" || body.code === "not_found") {
				onStale(body.error ?? "This folder changed. Nothing was deleted.");
				return;
			}
			if (!res.ok) {
				setFailure({ code: body.code ?? "error", error: body.error ?? `Delete failed (${res.status})` });
				setBusy(false);
				return;
			}
			const deletedChatIds = body.deletedChatIds ?? [];
			for (const chatId of deletedChatIds) {
				clearChatQuestionDraft(chatId);
				clearChatTextDrafts(chatId);
			}
			onDeleted({ deletedChatIds, graphRevision: body.graphRevision ?? 0 });
		} catch {
			setFailure({ code: "network", error: "Delete failed — network error. Try again." });
			setBusy(false);
		}
	};

	if (!folder) return null;
	return <DeleteSessionBody
				chat={{ id: folder.id, title: folder.name }}
				copy={folder.copy}
				traces={traces}
				busy={busy}
				failure={failure}
				onTraces={(next) => setTraces(next)}
				onClose={onClose}
				onRun={() => void run()}
				renderFrame={(frame) => <HostDialog open frame={frame} onClose={() => {
					if (busy) return "blocked";
					onClose(); return "closed";
				}} backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}>{frame.props.children}</HostDialog>}
			/>;
}
