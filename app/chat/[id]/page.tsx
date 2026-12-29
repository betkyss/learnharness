import { notFound } from "next/navigation";
import { ChatFromSeed } from "@/components/chat";
import { serializeSessionSeed } from "@/components/session-seed";
import {
	ANTIGRAVITY_PROVIDER,
	CLAUDE_CODE_PROVIDER,
	hasNoBoundRecord,
	isPluginRecordBoundPractice,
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
import { classifyChatSessionKind, compactionInFlight, firstComposerModel, getChat, isTurnRunning, projectChatClientMessages, readDispatchJobStatuses, readSettingsRecord, sessionCost, sessionKindHost, sessionKindUnavailableReason, sessionShape, turnFailure } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	const initial = getChat(id);
	if (!initial) notFound();
	const needsHost = initial.kind !== undefined && initial.kind !== "teach" && initial.kind !== "practice";
	const host = needsHost ? await sessionKindHost() : null;
	const chat = needsHost ? getChat(id) : initial;
	if (!chat) notFound();
	// The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	// over the settings record, server-read — the same gate home/new read. The
	// server's 503 stays the truth; this only decides whether the pill rides.
	const record = readSettingsRecord();
	// Plugin session kinds (stage B, P5): unavailable → the view opens read-only.
	const sessionKind = classifyChatSessionKind(chat, host);
	const inFlight = isTurnRunning(chat.id);
	const { messages: projected } = projectChatClientMessages(chat, inFlight);
	const native = sessionKind.status === "native";
	// Use the same tail policy as GET: a plugin kind replays its full history.
	const tail = sliceChatTailForClient(projected, native ? CLIENT_DEFAULT_TAIL_GROUPS : Infinity);
	const rawTurns = chat.turns ?? [];
	const initialPricing = {
		...sessionCost(chat),
		turnCosts: {},
		turnCount: rawTurns.length,
		cliBilled: rawTurns.some((t) => t.model.startsWith(`${CLAUDE_CODE_PROVIDER}:`) || t.model.startsWith(`${ANTIGRAVITY_PROVIDER}:`)),
		cacheHitRate: sessionCacheHitRate({ turns: rawTurns }),
	};
	const seedJson = serializeSessionSeed({
		messages: native ? sanitizeMessagesForClient(tail.messages, { compactHistoricalToolDetails: tail.truncated }) : projected,
		jobs: readDispatchJobStatuses(chat.id),
		modelDisplay: firstComposerModel(record?.models, chat.settings),
	});
	return (
		<ChatFromSeed
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			{...(sessionKind.status === "unavailable" ? { initialKindUnavailable: sessionKindUnavailableReason(sessionKind) } : {})}
			initialShape={sessionShape(sessionKind)}
			initialKindAppearance={sessionKind.status === "plugin" ? { label: sessionKind.definition.label, icon: sessionKind.definition.icon } : undefined}
			pluginRecordBoundPractice={isPluginRecordBoundPractice(chat)}
			hasRecord={chat.kind !== "practice" && !hasNoBoundRecord(chat)}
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
