"use client";

import type { ReactNode } from "react";
import { CheckIcon } from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { TranscriptChevron, TranscriptSummary } from "@/components/transcript-entry";

/** Shared research/PDF completion grammar. The host owns the summary; only
 * the expanded body is replaceable by a plugin renderer. */
export function WorkerResultDetails({ heading, children, icon = <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />, testId, headerTestId, headerTooltip, brief = false }: {
	heading: ReactNode;
	children: ReactNode;
	icon?: ReactNode;
	testId?: string;
	headerTestId?: string;
	headerTooltip?: string;
	brief?: boolean;
}) {
	const summary = (
		<TranscriptSummary data-testid={headerTestId} className="relative select-none">
			{icon}
			{heading}
			{brief && <>
				<span className="shrink-0 text-(--lh-transcript-quiet) group-open/worker-result:hidden">Read brief</span>
				<span className="hidden shrink-0 text-(--lh-transcript-quiet) group-open/worker-result:inline">Hide brief</span>
			</>}
			<TranscriptChevron />
		</TranscriptSummary>
	);
	return (
		<details data-testid={testId} className="group/worker-result w-full text-xs text-muted-foreground">
			{headerTooltip ? <Hint label={headerTooltip}>{summary}</Hint> : summary}
			<div className="mt-2">{children}</div>
		</details>
	);
}
