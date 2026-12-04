// Compaction points, shared by the server and the context bar. pi-durable blocks the next request ("force", the agent
// waits) above contextWindow - reserveTokens and starts a background summary backgroundTokens below that. We store the
// two points the UI drags and turn them into pi-durable's policy.
export interface CompactionPoints {
  /** A background summary starts here while the agent keeps working. */
  background: number;
  /** The next request waits for a summary here. */
  force: number;
}

export interface CompactionPolicyShape {
  enabled: boolean;
  reserveTokens: number;
  backgroundTokens: number;
  keepRecentTokens: number;
}

export const DEFAULT_POINTS: CompactionPoints = { background: 200_000, force: 250_000 };
export const STEP = 512;
export const MIN_BACKGROUND = 4_096;
export const GAP = 1_024;
/** Room always kept for the answer above the force point. */
export const MIN_RESERVE = 16_384;
export const KEEP_RECENT = 20_000;

/** Clamp points into a window, keeping the reserve and the gap. */
export function fit(window: number, p: CompactionPoints): CompactionPoints {
  const force = Math.min(Math.round(p.force), window - MIN_RESERVE);
  const background = Math.max(MIN_BACKGROUND, Math.min(Math.round(p.background), force - GAP));
  return { background, force: Math.max(force, background + GAP) };
}

export function toPolicy(window: number, points: CompactionPoints, enabled = true): CompactionPolicyShape {
  const fitted = fit(window, points);
  return {
    enabled,
    reserveTokens: window - fitted.force,
    backgroundTokens: fitted.force - fitted.background,
    keepRecentTokens: KEEP_RECENT,
  };
}

/** Snap a dragged point to STEP tokens. */
export const snap = (tokens: number) => Math.round(tokens / STEP) * STEP;

/** Why a requested change is rejected, or undefined when it is valid. */
export function validatePoints(window: number, p: CompactionPoints): string | undefined {
  if (!Number.isInteger(p.background) || !Number.isInteger(p.force)) return "Compaction points must be whole token counts.";
  if (p.background < MIN_BACKGROUND) return `The background point must be at least ${MIN_BACKGROUND} tokens.`;
  if (p.force - p.background < GAP) return `The background point must sit at least ${GAP} tokens below the force point.`;
  if (window - p.force < MIN_RESERVE)
    return `The force point must leave at least ${MIN_RESERVE} tokens of the ${window} token window.`;
  return undefined;
}
