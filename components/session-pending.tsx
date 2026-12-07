"use client";

import { lazy, Suspense, useMemo, useSyncExternalStore } from "react";
import { LoadingIndicator } from "./braille-spinner";
import { getCachedChatTail, subscribeSwr, SWR_KEYS, useCachedChatList, type SidebarChatItem } from "./client-swr";
import { phaseAt3, projectView } from "@/src/core";
import { PendingSessionActions } from "./plugin-chrome";
import { SessionTitle, SessionHeaderDetails } from "./session-header";
import { TopBar } from "./top-bar";

const CachedTranscript = lazy(() => import("./chat").then(module => ({ default: module.CachedTranscript })));
const emptySnapshot = () => undefined;

export function SessionPending({ id, selection }: { id: string; selection?: SidebarChatItem }) {
	const chats = useCachedChatList();
	const cached = useSyncExternalStore(notify => subscribeSwr(SWR_KEYS.chatTail(id), notify), () => getCachedChatTail(id), emptySnapshot);
	const summary = selection ?? chats?.find(chat => chat.id === id);
	const title = summary?.title ?? cached?.title ?? "";
	const kind = summary?.kind ?? cached?.kind;
	const phase = useMemo(() => summary?.phase ?? (cached ? phaseAt3(projectView(cached.messages), undefined, cached.initialPhase) : undefined), [summary?.phase, cached]);
	return (
		<div data-session-surface="" data-testid="chat-route-loading" className="flex h-dvh flex-col">
			<TopBar>
				<SessionTitle title={title} loading />
				<SessionHeaderDetails kind={kind} phase={phase} hasPlan={Boolean(summary?.hasPlan || cached?.tree)}
					actions={kind && <PendingSessionActions kind={kind === "practice" ? "practice" : "teaching"} />} />
			</TopBar>
			{cached ? (
				<Suspense fallback={<LoadingIndicator size="page" label="Loading session…" />}>
					<CachedTranscript key={id} snapshot={cached} />
				</Suspense>
			) : (
				<LoadingIndicator size="page" label="Loading session…" />
			)}
		</div>
	);
}
