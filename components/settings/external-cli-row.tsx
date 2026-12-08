"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { SettingsRow, Toggle } from "./controls";

/** The switch grants LearnHarness access to the CLI. Its checked state is
 * the saved opt-in, not a claim that the CLI has authenticated successfully. */
export function ExternalCliRow({ name, testid, enabled, ready, switching, onToggle, status, onCheck, checkDisabled, checkTestid, actions, children, error, onRetry }: {
	name: string; testid: string; enabled: boolean; ready: boolean; switching: boolean; onToggle: (enabled: boolean) => void;
	status: string; onCheck?: () => void; checkDisabled: boolean; checkTestid?: string;
	actions?: ReactNode; children: ReactNode; error?: string | null; onRetry: () => void;
}) {
	return <div className="space-y-2" role="group" aria-label={name} data-testid={testid}>
		<SettingsRow label={name}>
			<Toggle label={name} checked={enabled} disabled={!ready || switching} onChange={onToggle} />
		</SettingsRow>
		{!enabled && switching && <span role="status" className="text-xs text-muted-foreground">Enabling…</span>}
		{enabled && <>
			<div className="flex flex-wrap items-center gap-3">
				<span role="status" className="text-xs text-muted-foreground">{status}</span>
				{onCheck && <Button type="button" size="xs" variant="outline" className="cursor-pointer max-md:min-h-9 max-md:px-3 disabled:cursor-not-allowed" disabled={checkDisabled} onClick={onCheck} data-testid={checkTestid}>Check again</Button>}
				{actions}
			</div>
			{children}
		</>}
		{error && <p role="alert" className="text-xs text-error">{error}{" "}<button type="button" className="underline" disabled={checkDisabled} onClick={onRetry}>Retry</button></p>}
	</div>;
}
