"use client";

import { Button } from "@/components/ui/button";
import { TranscriptChevron, TranscriptSummary } from "@/components/transcript-entry";
import { cn } from "@/lib/utils";
import type { MermaidErrorComponentProps } from "streamdown";

/**
 * Fallback for mermaid diagrams that fail to parse — wired via Streamdown's
 * `mermaid.errorComponent`. Replaces the default light-themed red box with a
 * card matching the app: tuck the diagnostic and source into a disclosure
 * so a broken diagram doesn't flood the transcript, and offer a retry.
 */
export const MermaidError = ({
	chart,
	error,
	retry,
	className,
	displayOnly = false,
}: MermaidErrorComponentProps & { className?: string; displayOnly?: boolean }) => (
	<div
		className={cn(
			"my-4 rounded-xl border border-destructive/40 bg-destructive/5 p-4",
			className,
		)}
		data-streamdown="mermaid-error"
	>
		<p className="text-sm font-medium text-destructive">
			Diagram failed to render
		</p>
		{displayOnly ? <MermaidDiagnostics error={error} chart={chart} /> : <details className="mt-3">
			<TranscriptSummary>
				Details <TranscriptChevron />
			</TranscriptSummary>
			<MermaidDiagnostics error={error} chart={chart} />
		</details>}
		{!displayOnly && <Button className="mt-3" onClick={retry} size="sm" variant="outline">
			Retry
		</Button>}
	</div>
);

function MermaidDiagnostics({ error, chart }: Pick<MermaidErrorComponentProps, "error" | "chart">) {
	return <>
		<p className="mt-2 break-words font-mono text-xs text-muted-foreground">{error}</p>
		<pre className="mt-2 overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs text-foreground">{chart}</pre>
	</>;
}
