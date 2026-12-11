import { cn } from "@/lib/utils";

/**
 * THE BRAILLE SPINNER (owner, minimal-color round): the one working-state
 * indicator, in the terminal's own glyph language. Pure function + CSS —
 * no JS frame timer, no React re-render per frame; each frame is a tiny
 * <g> whose opacity is compositor-animated, so the cost is below the old
 * breathing dot's (which animated opacity AND transform).
 *
 * Geometry: the classic cli-spinner sequence (⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏, 10 frames,
 * 80ms each — 800ms cycle) as EXACT dot bitmaps in a 2×4 braille cell
 * (dots 1-3 = left column, 4-6 = right). One shared keyframes (globals.css
 * .braille-frame) holds each frame visible for its 10% slice; frames
 * stagger via positive animation-delay, so frame 0 leads from first paint.
 *
 * Static fallback (SSR pre-hydrate, prefers-reduced-motion, print): frame
 * 0 (⠋) shows — a legible glyph, not a blank. Motion is honest here: it
 * exists only while a turn is in flight and vanishes the moment it ends.
 */
const FRAMES: ReadonlyArray<{ dots: ReadonlyArray<readonly [number, number]> }> = [
	{ dots: [[1, 1], [1, 3], [3, 1]] },
	{ dots: [[1, 1], [3, 1], [3, 3]] },
	{ dots: [[1, 1], [3, 1], [3, 3], [3, 5]] },
	{ dots: [[3, 1], [3, 3], [3, 5]] },
	{ dots: [[1, 5], [3, 1], [3, 3], [3, 5]] },
	{ dots: [[1, 5], [3, 3], [3, 5]] },
	{ dots: [[1, 3], [1, 5], [3, 5]] },
	{ dots: [[1, 1], [1, 3], [1, 5], [3, 5]] },
	{ dots: [[1, 1], [1, 3], [1, 5]] },
	{ dots: [[1, 1], [1, 3], [1, 5], [3, 1]] },
];

/** The animation constants (mirrors globals.css .braille-frame). */
export const SPINNER_FRAME_MS = 80;
export const SPINNER_FRAMES = FRAMES.length;

export function BrailleSpinner({
	className,
	label = "Working",
	decorative = false,
}: {
	/** Sizing/position classes; height drives the scale (width is the cell's 1:2 aspect). */
	className?: string;
	/** The accessible name of the state this spinner announces. */
	label?: string;
	/** When wrapped inside an outer role="status" container (e.g. LoadingIndicator), hide the SVG from assistive tech. */
	decorative?: boolean;
}) {
	return (
		<svg
			viewBox="0 0 4 8"
			data-testid="braille-spinner"
			role={decorative ? undefined : "status"}
			aria-label={decorative ? undefined : label}
			aria-hidden={decorative ? "true" : undefined}
			className={cn("h-3 w-auto shrink-0 text-foreground", className)}
		>
			{FRAMES.map((frame, k) => (
				<g
					key={k}
					className="braille-frame"
					data-frame={k}
					style={{ animationDelay: `${k * SPINNER_FRAME_MS}ms` }}
				>
					{frame.dots.map(([cx, cy]) => (
						<circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={0.8} className="fill-current" />
					))}
				</g>
			))}
		</svg>
	);
}

export type LoadingSize = "inline" | "compact" | "section" | "page";

export const LOADING_SIZE_CLASSES: Record<LoadingSize, { container: string; spinner: string }> = {
	inline: {
		container: "inline-flex items-center justify-center",
		spinner: "h-3.5 text-current",
	},
	compact: {
		container: "flex w-full items-center justify-center px-3 py-4",
		spinner: "h-4 md:h-5 text-muted-foreground",
	},
	section: {
		container: "flex w-full items-center justify-center px-4 py-8",
		spinner: "h-5 md:h-6 text-muted-foreground",
	},
	page: {
		container: "flex h-full min-h-32 w-full flex-1 items-center justify-center px-4 py-8",
		spinner: "h-6 md:h-8 text-muted-foreground",
	},
};

/** Unified icon-only loading indicator used across every loading surface:
 *  centered in its container, responsive across mobile & MacBook, and visually
 *  wordless (accessible status text lives in sr-only only). */
export function LoadingIndicator({
	label = "Loading…",
	size = "section",
	className,
	spinnerClassName,
	"data-testid": testId,
	"aria-busy": busy,
}: {
	label?: string;
	size?: LoadingSize;
	className?: string;
	spinnerClassName?: string;
	"data-testid"?: string;
	"aria-busy"?: boolean;
}) {
	const preset = LOADING_SIZE_CLASSES[size];
	const Tag = size === "inline" ? "span" : "div";
	return (
		<Tag
			role="status"
			aria-busy={busy}
			data-testid={testId ?? "loading-indicator"}
			data-loading-size={size}
			className={cn(preset.container, className)}
		>
			<BrailleSpinner decorative className={cn(preset.spinner, spinnerClassName)} />
			<span className="sr-only">{label}</span>
		</Tag>
	);
}
