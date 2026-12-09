// Small statistics jobs reach for when they pick what moved: a window against the one before it, and a step rate now
// against before. Code owns the numbers, so a model never does this arithmetic.

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: readonly number[]) => {
  const m = mean(xs);
  return xs.length > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1)) : 0;
};

export interface Comparison {
  /** The recent window's mean. */
  recent: number;
  /** The earlier window's mean. */
  prior: number;
  /** recent against prior, as a percent change (0 when prior is 0). */
  pct: number;
  /** recent against prior in standard errors of a recent-window mean, from the earlier window's spread. */
  z: number;
}

/**
 * The last `recent` values of a daily series against the `prior` values before them: compare(daily, 1, 7) is the newest
 * day against its trailing week, compare(daily, 7, 28) the last week against the 4 weeks before. The spread has a floor
 * of 5% of the earlier mean, so a flat series does not turn a tiny change into a huge z.
 */
export function compare(series: readonly number[], recent = 7, prior = 28): Comparison {
  const now = series.slice(-recent);
  const before = series.slice(-(recent + prior), -recent);
  const r = mean(now);
  const p = mean(before);
  const spread = Math.max(sd(before), Math.abs(p) * 0.05, 1e-9);
  return { recent: r, prior: p, pct: p ? ((r - p) / Math.abs(p)) * 100 : 0, z: (r - p) / (spread / Math.sqrt(Math.max(1, now.length))) };
}

export interface RateChange {
  now: number;
  before: number;
  /** now minus before, in percentage points. */
  points: number;
  /** A two-proportion z: 4 of 4 against 8 of 12 is no move, 3 of 14 against 10 of 13 is. */
  z: number;
}

/**
 * A step rate now against before (checkouts that reached the card form, say). Fewer than `min` people at the step
 * before, in either window, is no move: z 0.
 */
export function rateZ(now: { hits: number; total: number }, before: { hits: number; total: number }, min = 10): RateChange {
  const a = now.total ? now.hits / now.total : 0;
  const b = before.total ? before.hits / before.total : 0;
  const points = (a - b) * 100;
  if (now.total < min || before.total < min) return { now: a, before: b, points, z: 0 };
  const pooled = (now.hits + before.hits) / (now.total + before.total);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / now.total + 1 / before.total)) || 1e-9;
  return { now: a, before: b, points, z: (a - b) / se };
}
