import { chatRecordTarget, classifyChatSessionKind, compactionInFlight, deleteChatSession, getChat, getPluginHost, isTurnRunning, sessionCoverage, sessionCoverageOf, sessionCost, sessionKindStatus, stores, turnFailure, type ChatDeleteMode, pluginQuestionAvailabilityOf, reconcilePluginQuestionCompatibility, pluginProblemAvailabilityOf, projectChatClientMessages, projectNativePoseMessages, sideChats } from "@/src/server";
import { ANTIGRAVITY_PROVIDER, CLAUDE_CODE_PROVIDER, derivePlanStatusesLh, firstTeachingStepByNode, projectView, pendingPluginQuestionOf, activeProblemOf, sanitizeMessagesForClient, serializePlanStatuses, sessionCacheHitRate, sliceChatTailForClient } from "@/src/core";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const searchParams = new URL(req.url).searchParams;
	const view = searchParams.get("view");
	if (view === "stats") {
		// Stats refreshes don't adopt history or need plugin availability.
		const chat = stores.chatStore.getChat(id);
		return chat ? Response.json({ turns: chat.turns, pricing: sessionCost(chat) })
			: Response.json({ error: "Not found" }, { status: 404 });
	}
	if (view === "coverage") {
		const chat = stores.chatStore.getChat(id);
		return chat ? Response.json({ coverage: await sessionCoverage(id, chat) })
			: Response.json({ error: "Not found" }, { status: 404 });
	}
	if (view === "settings") {
		const chat = stores.chatStore.getChat(id);
		return chat ? Response.json({ settings: chat.settings })
			: Response.json({ error: "Not found" }, { status: 404 });
	}
	if (view === "meta") {
		const chat = stores.chatStore.getChat(id);
		return chat
			? Response.json({
					messageCount: chat.messages.length,
					lastMessageId: chat.messages.at(-1)?.id ?? null,
					turnInFlight: isTurnRunning(id),
					turnError: turnFailure(id),
					compacting: compactionInFlight(id),
				})
			: Response.json({ error: "Not found" }, { status: 404 });
	}
	let chat = stores.chatStore.getChat(id);
	if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	chat = await reconcilePluginQuestionCompatibility(stores.chatStore, id, chat);
	if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	let host: Awaited<ReturnType<typeof getPluginHost>> | null = null;
	const initialMessages = projectNativePoseMessages(chat);
	if ((chat.kind !== undefined && chat.kind !== "teach" && chat.kind !== "practice") || pendingPluginQuestionOf(initialMessages) || activeProblemOf(initialMessages)?.pluginProblem) {
		try { host = await getPluginHost(); } catch { /* unavailable fallback */ }
		// After startup, use one synchronous snapshot for status and projection.
		chat = getChat(id);
		if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	}
	const session = classifyChatSessionKind(chat, host);
	const native = session.status === "native";
	const liveHost = session.status === "unavailable" ? null : host;
	const { messages, dismissOnly } = projectChatClientMessages(chat);
	const projected = { ...chat, messages, ...(chat.sideChats ? { sideChats: sideChats.projectThreads(chat) } : {}) };
	const tailParam = searchParams.get("tail");
	const tailParsed = tailParam !== null ? Number.parseInt(tailParam, 10) : NaN;
	// Keep plugin history intact: the selected-practice projection can need
	// a pose/attempt before the cut and plugins can read the saved native data.
	const tailSlice = Number.isFinite(tailParsed) && tailParsed > 0
		? sliceChatTailForClient(messages, native ? Math.min(tailParsed, 2000) : Infinity)
		: null;
	const responseMessages = native
		? sanitizeMessagesForClient(tailSlice?.messages ?? messages, tailSlice?.truncated ? { compactHistoricalToolDetails: true } : undefined)
		: messages;
	// Omit binary snapshot pools and unused extraction logs from chat reads;
	// on `?tail=N` also replace the verbose `turns` array with aggregated pricing
	// summary fields (StatsBar lazily pulls `?view=stats` for per-turn details).
	const { imageSnapshots: _imageSnapshots, extractions: _extractions, turns: rawTurns, sessionKindBinding: _sessionKindBinding, antigravityResume: _nativeSession, ...record } = projected;
	const fullPricing = sessionCost(chat);
	const pricing = tailSlice
		? {
				...fullPricing,
				turnCosts: {},
				turnCount: rawTurns?.length ?? 0,
				cliBilled: rawTurns?.some((t) => t.model.startsWith(`${CLAUDE_CODE_PROVIDER}:`) || t.model.startsWith(`${ANTIGRAVITY_PROVIDER}:`)) ?? false,
				cacheHitRate: sessionCacheHitRate({ turns: rawTurns }),
			}
		: fullPricing;
	return Response.json({
		...record,
		...(tailSlice ? {} : { turns: rawTurns }),
		messages: responseMessages,
		...(tailSlice
			? {
					totalMessages: tailSlice.totalMessages,
					omittedViewGroups: tailSlice.omittedViewGroups,
					truncated: tailSlice.truncated,
					initialPhase: tailSlice.startPhase,
					planSteps: tailSlice.truncated && chat.tree ? [...firstTeachingStepByNode(projectView(projected.messages))] : null,
					planStatuses: tailSlice.truncated && chat.tree ? serializePlanStatuses(derivePlanStatusesLh(chat.tree, chat.messages)) : null,
				}
			: {}),
		pluginQuestionAvailability: pluginQuestionAvailabilityOf(projected, dismissOnly ? undefined : liveHost?.resolveQuestionType),
		pluginProblemAvailability: pluginProblemAvailabilityOf(projected, liveHost?.resolveProblemType),
		pricing,
		turnInFlight: isTurnRunning(id),
		// Also reaches idle views that missed the failing turn's stream.
		turnError: turnFailure(id),
		compacting: compactionInFlight(id),
		coverage: sessionCoverageOf(chat, chatRecordTarget(chat, session, host)),
		...(session.status !== "native" ? { sessionKind: sessionKindStatus(session) } : {}),
	});
}

/**
 * Rename (2026-09-17): the header's click-to-edit title commits here.
 * Validation is a single rule — a non-empty string after trim (the store's
 * "Untitled session" floor is never reached from this route). updatedAt is
 * deliberately NOT bumped: a rename must not reorder the sidebar (same
 * rule as the settings PUT).
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const body = (await req.json().catch(() => null)) as { title?: unknown } | null;
	if (typeof body?.title !== "string" || body.title.trim() === "") {
		return Response.json({ error: "title must be a non-empty string" }, { status: 400 });
	}
	const title = body.title.trim();
	const record = stores.chatStore.renameChat(id, title);
	return Response.json({ title: record.title });
}

/**
 * DELETE /api/chats/[id]?mode=preserve|purge — session deletion
 * (wave 6, owner rulings 2026-09-22/23). The mode is REQUIRED and explicit:
 * no default, because the two differ in destructiveness —
 *
 *   preserve        the session record, its jobs, and its extraction
 *                   bookkeeping (coverage/checkpoint rows) die; the graph
 *                   keeps every contribution the session merged.
 *   purge           "this session never happened": every ledger trace of
 *                   the session goes too — provenance, link lines,
 *                   events, mappings — and orphaned nodes die entirely
 *                   (shared nodes survive automatically, their other
 *                   sessions' content intact). A session whose record
 *                   is a plugin record also calls that record's
 *                   purge(chatId, signal) after clearing its coverage.
 *
 * 409 for conflicting work/reservations or an unavailable purge; 503 if
 * extraction cannot wind down after cancellation. A purge can fail after
 * invalidating coverage. The response reports the effects reached and
 * whether the source remains; success includes the new graphRevision.
 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const mode = new URL(req.url).searchParams.get("mode");
	if (mode !== "preserve" && mode !== "purge") {
		return Response.json(
			{
				error: 'mode is required and must be "preserve" or "purge"',
				code: "bad_mode",
			},
			{ status: 400 },
		);
	}
	const outcome = await deleteChatSession(id, mode as ChatDeleteMode);
	if (!outcome.ok) {
		return Response.json(
			{
				error: outcome.error,
				code: outcome.code,
				...(outcome.jobIds ? { jobIds: outcome.jobIds } : {}),
				...(outcome.report ? { report: outcome.report } : {}),
			},
			{ status: outcome.status },
		);
	}
	return Response.json({
		ok: true,
		mode: outcome.mode,
		stats: outcome.stats,
		jobsRemoved: outcome.jobsRemoved,
		graphRevision: outcome.graphRevision,
		report: outcome.report,
	});
}

