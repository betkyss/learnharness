"use client";

import { useId, useMemo } from "react";
import { derivedNodeStatus, derivePlanStatuses, mergePlanStatuses, type PlanTree, type SerializedPlanStatuses } from "@/src/core";
import {
	PlanDiagram,
	PlanLayoutProbe,
	GRAPH_PAD,
	latestTree,
	usePlanLayout,
	type PopupMessage,
} from "@/components/plan-block";
import { useAppearance } from "@/components/settings/appearance";

// Leave space around the desktop miniature for the current node's glow.
const MARGIN_PAD = GRAPH_PAD + 16;

/** True when the transcript holds a plan tree. Gates the marginalia's
 *  clickable flank (chat.tsx): PlanMarginalia renders null without a
 *  tree, but the WRAPPER button must unmount too — a JSX element is
 *  always truthy, so gating on it alone left a phantom click target in
 *  the bottom-right whenever a question was pending with no plan
 *  (owner report, UI round 2026-10-01). */
export function planExists(messages: readonly PopupMessage[]): boolean {
	const tree = latestTree(messages);
	return !!tree && tree.nodes.length > 0;
}

export function PlanMarginalia({
	messages,
	tree: treeProp,
	baseStatuses,
}: {
	messages: readonly PopupMessage[];
	tree?: PlanTree | null;
	baseStatuses?: SerializedPlanStatuses | null;
}) {
	const markerId = useId().replace(/[^a-zA-Z0-9-]/g, "");
	const tree = useMemo(() => (treeProp !== undefined ? treeProp : latestTree(messages)), [treeProp, messages]);
	const statuses = useMemo(
		() => (tree ? mergePlanStatuses(tree, baseStatuses, derivePlanStatuses(tree, messages as Parameters<typeof derivePlanStatuses>[1])) : null),
		[tree, baseStatuses, messages],
	);
	const plan = usePlanLayout(tree);
	const { appearance } = useAppearance();
	if (!tree || tree.nodes.length === 0) return null; // no plan yet: nothing in the margin
	const statusOf = (id: string) => (statuses ? derivedNodeStatus(statuses, id) : "upcoming");
	return (
		<>
			<PlanDiagram
				layout={plan.layout}
				nodes={tree.nodes}
				edges={tree.edges}
				statusOf={statusOf}
				glowId={statuses?.current ?? null}
				markerId={markerId}
				pad={MARGIN_PAD}
				textCap={appearance.proseFontSize}
				fill
			/>
			<PlanLayoutProbe probe={plan.probe} />
		</>
	);
}
