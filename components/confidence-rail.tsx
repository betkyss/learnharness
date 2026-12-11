import type { CSSProperties, HTMLAttributes, KeyboardEventHandler } from "react";
import { cn } from "@/lib/utils";
import { CONFIDENCE_STOPS } from "@/src/core";

/**
 * The confidence RAIL — the slider's paint, shared by two surfaces so they
 * can never drift apart (owner, 2026-10-01):
 *
 *   - the dock's live slider (question-dock) — a transparent range input
 *     rides on top of this paint, disc and all;
 *   - the ANSWERED card (owner round 6) — the same rail with NO disc,
 *     which itself communicates "this is a record, not a control".
 *
 * Geometry law: the rail spans the thumb-CENTER range (inset half the thumb width
 * per side) so the dock's 0/100 stops sit flush at the very ends.
 * The static card has no thumb, but keeps the identical shape.
 *
 * Stack law: Theme background base (the darker main background), SOLID stop ticks
 * as background layers UNDER the fill, and the fill itself TRANSPARENT
 * past the value — so ticks show only on the empty side, never over the
 * color. Ticks skip 0 and 100 (the rail's ends already say those).
 */

/** The six-step theme-adaptive ramp: 0 error → 50 warning → 100 success,
 *  derived from active theme tokens so every dark, light, and custom palette
 *  stays harmonious without hardcoded muddy hexes. */
export const CONFIDENCE_COLORS: readonly string[] = [
	"color-mix(in oklab, var(--lh-error) 82%, var(--foreground))", // 0
	"color-mix(in oklab, var(--lh-error) 45%, var(--lh-warning))", // 30
	"var(--lh-warning)", // 50
	"color-mix(in oklab, var(--lh-warning) 45%, var(--lh-success))", // 70
	"color-mix(in oklab, var(--lh-success) 82%, var(--lh-warning))", // 90
	"var(--lh-success)", // 100
];

/** The stop ticks: the foreground ink at 35% (the old fixed
 *  rgba(230,230,230,.35) was the dark foreground's value). */
const RAIL_TICK = "color-mix(in oklab, var(--foreground) 35%, transparent)";

/** The rail's paint for a stop value (0–100). */
export function confidenceRailStyle(value: number): CSSProperties {
	const color = CONFIDENCE_COLORS[CONFIDENCE_STOPS.indexOf(value)] ?? CONFIDENCE_COLORS[2]!;
	return {
		backgroundColor: "var(--background)",
		backgroundImage: [
			`linear-gradient(90deg, ${color} 0%, ${color} ${value}%, transparent ${value}%, transparent 100%)`,
			...[30, 50, 70, 90].map(() => `linear-gradient(90deg, ${RAIL_TICK}, ${RAIL_TICK})`),
		].join(", "),
		backgroundSize: ["100% 100%", "1px 100%", "1px 100%", "1px 100%", "1px 100%"].join(", "),
		backgroundPosition: ["0 0", ...[30, 50, 70, 90].map((p) => `${p}% 0`)].join(", "),
		backgroundRepeat: "no-repeat",
	};
}

// Geometry shared with the native detached question layout stand-in. The
// dock's surrounding CONFIDENCE_ROW_PAD supplies its vertical spacing; the
// rail itself has no separator or extra padding.
export const QC_CONFIDENCE_ROW = "flex items-center gap-3";
export const QC_CONFIDENCE_LABEL = "shrink-0 text-xs font-medium uppercase tracking-wide";
export const QC_CONFIDENCE_TRACK = "relative h-9 md:h-4 min-w-0 flex-1";
// The symmetric flex gap and rail insets balance label and value.
// The slot fits "100%" exactly, with shorter values centered in it.
export const QC_CONFIDENCE_VALUE = "w-[4ch] shrink-0 text-center font-mono text-sm tabular-nums";

function nearestConfidenceStop(value: number): number {
	let best = 0;
	for (let i = 1; i < CONFIDENCE_STOPS.length; i++) {
		if (Math.abs(CONFIDENCE_STOPS[i]! - value) < Math.abs(CONFIDENCE_STOPS[best]! - value)) best = i;
	}
	return CONFIDENCE_STOPS[best]!;
}

/** The live rail. The native dock keeps its document keyboard machine; a
 * standalone caller may supply a focused-range keyboard handler instead. */
export function ConfidenceControl({ label, ariaLabel, title, value, disabled, onChange, onKeyDown }: {
	label: string; ariaLabel?: string; title?: string; value: number; disabled?: boolean;
	onChange: (value: number) => void; onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
}) {
	return <div className={QC_CONFIDENCE_ROW}>
		<span className={cn(QC_CONFIDENCE_LABEL, disabled ? "text-muted-foreground/50" : "text-muted-foreground")}>{label}</span>
		<div className={cn(QC_CONFIDENCE_TRACK, disabled && "opacity-40")} data-testid="confidence-track">
			{/* The positioned input follows the rail in DOM order so its thumb paints
			    above it. The inset is exactly half the thumb width: 12px on mobile, 8px on desktop. */}
			<div aria-hidden data-testid="confidence-rail"
				className="pointer-events-none absolute top-1/2 left-3 right-3 md:left-2 md:right-2 h-1.5 -translate-y-1/2 rounded-full border border-border"
				style={confidenceRailStyle(value)} />
			<input type="range" min={0} max={100} step={1} value={value} disabled={disabled}
				aria-label={ariaLabel ?? label} aria-valuetext={`${value} percent`} title={title} data-testid="confidence-slider"
				onChange={event => onChange(nearestConfidenceStop(Number(event.target.value)))} onKeyDown={onKeyDown}
				style={{ color: CONFIDENCE_COLORS[CONFIDENCE_STOPS.indexOf(value)] }}
				className={cn(
					"absolute inset-0 h-9 md:h-4 w-full cursor-pointer appearance-none bg-transparent outline-none",
					"[&::-webkit-slider-runnable-track]:h-9 md:[&::-webkit-slider-runnable-track]:h-4 [&::-webkit-slider-runnable-track]:bg-transparent",
					"[&::-webkit-slider-thumb]:size-6 [&::-webkit-slider-thumb]:mt-1.5 md:[&::-webkit-slider-thumb]:mt-0 md:[&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-current",
					"[&::-moz-range-track]:h-9 md:[&::-moz-range-track]:h-4 [&::-moz-range-track]:bg-transparent",
					"[&::-moz-range-thumb]:size-6 md:[&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-current",
				)} />
		</div>
		<span data-testid="confidence-value" className={cn(QC_CONFIDENCE_VALUE, disabled && "text-muted-foreground/50")}>
			{disabled ? "—" : `${value}%`}
		</span>
	</div>;
}

export function ConfidenceReadout({ value, className, ...props }: HTMLAttributes<HTMLDivElement> & { value: number }) {
	return <div {...props} className={cn("flex items-center gap-3", className)}>
		<ConfidenceRail value={value} className="min-w-0 flex-1" />
		<span className="w-[4ch] shrink-0 text-center font-mono text-sm tabular-nums text-muted-foreground">{value}%</span>
	</div>;
}

/** The static rail — the slider's look, disc removed. */
export function ConfidenceRail({ value, className }: { value: number; className?: string }) {
	return (
		<div
			aria-hidden
			data-testid="confidence-rail"
			className={cn("h-1.5 w-full rounded-full border border-border", className)}
			style={confidenceRailStyle(value)}
		/>
	);
}
