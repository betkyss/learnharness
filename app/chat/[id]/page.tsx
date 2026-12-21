import { notFound } from "next/navigation";
import { ChatFromSeed } from "@/components/chat";
import { serializeSessionSeed } from "@/components/session-seed";
import {
	CLAUDE_CODE_PROVIDER,
	CLIENT_DEFAULT_TAIL_GROUPS,
	derivePlanStatusesLh,
	firstTeachingStepByNode,
	projectView,
	sanitizeMessagesForClient,
	serializePlanStatuses,
	sessionCacheHitRate,
	sliceChatTailForClient,
	slotsConfigured,
} from "@/src/core";
import { compactionInFlight, firstComposerModel, getChat, isTurnRunning, projectNativePoseMessages, readDispatchJobStatuses, readSettingsRecord, sessionCost, turnFailure } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	const chat = getChat(id);
	if (!chat) notFound();
	// The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	// over the settings record, server-read — the same gate home/new read. The
	// server's 503 stays the truth; this only decides whether the pill rides.
	const record = readSettingsRecord();
	const inFlight = isTurnRunning(chat.id);
	const projected = projectNativePoseMessages(chat, inFlight);
	const tail = sliceChatTailForClient(projected, CLIENT_DEFAULT_TAIL_GROUPS);
	const rawTurns = chat.turns ?? [];
	const initialPricing = {
		...sessionCost(chat),
		turnCosts: {},
		turnCount: rawTurns.length,
		cliBilled: rawTurns.some((t) => t.model.startsWith(`${CLAUDE_CODE_PROVIDER}:`)),
		cacheHitRate: sessionCacheHitRate({ turns: rawTurns }),
	};
	const seedJson = serializeSessionSeed({
		messages: sanitizeMessagesForClient(tail.messages, { compactHistoricalToolDetails: tail.truncated }),
		jobs: readDispatchJobStatuses(chat.id),
		modelDisplay: firstComposerModel(record?.models, chat.settings),
	});
	return (
		<ChatFromSeed
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			seedJson={seedJson}
			initialTotalMessages={tail.totalMessages}
			initialOmittedViewGroups={tail.omittedViewGroups}
			initialTruncated={tail.truncated}
			initialPhase={tail.startPhase}
			initialPlanSteps={tail.truncated && chat.tree ? [...firstTeachingStepByNode(projectView(projected))] : null}
			initialPlanTree={chat.tree ?? null}
			initialPlanStatuses={tail.truncated && chat.tree ? serializePlanStatuses(derivePlanStatusesLh(chat.tree, chat.messages)) : null}
			initialPricing={initialPricing}
			initialError={turnFailure(chat.id)}
			initialConfigured={slotsConfigured(record?.models)}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={inFlight}
			initiallyCompacting={compactionInFlight(chat.id)}
		/>
	);
}
