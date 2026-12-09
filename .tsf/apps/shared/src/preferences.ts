// User preferences: what the engineer wants more or less of, as text with a weight. Thumbs in any page, the agent's
// preference tools, the Preferences tab and the CLI all write the same list. Eager preferences load into the agent's
// context when a context starts (boot, new context, compaction); lazy ones load only when their condition applies.

/** -3 to 3, never 0: 1x, 2x or 3x for or against. */
export const PREFERENCE_WEIGHTS = [-3, -2, -1, 1, 2, 3] as const;
export type PreferenceWeight = (typeof PREFERENCE_WEIGHTS)[number];

export type PreferenceLoad = "eager" | "lazy";
/** rating: a thumb in a page. agent: the agent saved it. user: typed in the Preferences tab or the CLI. */
export type PreferenceSource = "rating" | "agent" | "user";

export interface Preference {
  /** "pref-<n>". */
  id: string;
  /** What to repeat or avoid, in words. */
  text: string;
  weight: PreferenceWeight;
  load: PreferenceLoad;
  /** Lazy only: when it applies, like "when building charts". */
  condition?: string;
  source: PreferenceSource;
  /** A rating's page. */
  page?: { id: string; title: string };
  createdAt: number;
  updatedAt: number;
}

export const isPreferenceWeight = (n: unknown): n is PreferenceWeight => PREFERENCE_WEIGHTS.includes(n as PreferenceWeight);

/** "+2x", "-1x". */
export const weightLabel = (weight: number): string => `${weight > 0 ? "+" : "-"}${Math.abs(weight)}x`;

/** One more thumb in a direction: up from a down starts at +1, and a fourth press clears it (0). */
export function nextWeight(current: number, direction: 1 | -1): number {
  if (current === 0 || Math.sign(current) !== direction) return direction;
  return Math.abs(current) >= 3 ? 0 : current + direction;
}
