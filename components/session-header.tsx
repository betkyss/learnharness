"use client";

import { DumbbellIcon, WaypointsIcon } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";
import { BrailleSpinner } from "./braille-spinner";
import { ConnectionStatusPill } from "./server-events";
import { getSwrData, subscribeSwr, SWR_KEYS, type SettingsApiPayload } from "./client-swr";
import { resolveSettings } from "@/src/core";
import { cn } from "@/lib/utils";
import { Hint } from "./ui/hint";
import { PhaseChip } from "./phase-divider";
import { blurAfterPointerClick } from "./focus-hygiene";
import type { Phase3 } from "@/src/core";

export function SessionTitle({ title, onRename, loading }: { title: string; onRename?: () => void; loading?: boolean }) {
	return (
		<>
			<Hint label="Rename session" action="rename-session" side="bottom">
				<button
					type="button"
					disabled={!onRename}
					onClick={onRename}
					title={title}
					data-plugin-chrome-title
					className="lh-no-drag relative -mx-1.5 min-w-0 flex-1 shrink truncate rounded-md px-1.5 max-md:min-h-9 text-left font-title text-base leading-5 md:text-sm transition-colors enabled:cursor-text enabled:hover:bg-row-hover"
				>
					{title}
				</button>
			</Hint>
			{loading && (
				<span className="inline-flex shrink-0 items-center justify-center">
					<BrailleSpinner label="Loading session" className="h-3.5 text-muted-foreground" />
				</span>
			)}
			<div className="hidden sm:block sm:min-w-4 sm:flex-1" aria-hidden="true" />
		</>
	);
}

function SessionPlanChip({ open = false, onToggle }: { open?: boolean; onToggle?: () => void }) {
	const label = open ? "Close the plan" : "Open the full plan";
	return (
		<Hint label={label} side="bottom">
			<button
				type="button"
				data-testid="plan-chip"
				aria-label={label}
				aria-expanded={open}
				disabled={!onToggle}
				onClick={(event) => { blurAfterPointerClick(event); onToggle?.(); }}
				className={cn(
					"lh-no-drag flex shrink-0 items-center justify-center gap-1.5 rounded-full border px-2 py-0.5 max-md:min-h-9 max-md:min-w-9 text-xs font-medium uppercase tracking-wide transition-colors enabled:cursor-pointer",
					open
						? "border-border bg-accent text-foreground"
						: "border-border/80 text-muted-foreground enabled:hover:border-border enabled:hover:text-foreground",
				)}
			>
				<WaypointsIcon className="size-3.5 text-primary" aria-hidden />
				<span className="hidden sm:inline">Plan</span>
			</button>
		</Hint>
	);
}

function SessionPhase({ kind, phase }: { kind?: "practice" | "teach"; phase?: Phase3 }) {
	if (kind !== "practice") return phase ? <PhaseChip phase={phase} /> : null;
	return (
		<span data-testid="phase-chip" data-phase="practice" aria-hidden="true"
			className="pointer-events-none flex shrink-0 select-none items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
			<DumbbellIcon className="size-3" />
			Practice
		</span>
	);
}

const subscribeSettings = (notify: () => void) => subscribeSwr(SWR_KEYS.settings, notify);
const readGraphEnabled = () => resolveSettings(getSwrData<SettingsApiPayload>(SWR_KEYS.settings)?.settings ?? null).graph.enabled;
const defaultGraphEnabled = () => resolveSettings(null).graph.enabled;

export function SessionHeaderDetails({ kind, phase, hasPlan, planOpen = false, onTogglePlan, coverage, actions }: {
	kind?: "practice" | "teach"; phase?: Phase3; hasPlan: boolean; planOpen?: boolean; onTogglePlan?: () => void;
	coverage?: ReactNode; actions?: ReactNode;
}) {
	const graphEnabled = useSyncExternalStore(subscribeSettings, readGraphEnabled, defaultGraphEnabled);
	return (
		<>
			<ConnectionStatusPill className="lh-no-drag inline-flex shrink-0 items-center gap-1 rounded-full border border-control-edge bg-control px-2 py-0.5 text-xs text-muted-foreground" />
			{hasPlan && <SessionPlanChip open={planOpen} onToggle={onTogglePlan} />}
			{kind === "teach" && graphEnabled && <div className="size-5 shrink-0">{coverage}</div>}
			<SessionPhase kind={kind} phase={phase} />
			{actions}
		</>
	);
}
