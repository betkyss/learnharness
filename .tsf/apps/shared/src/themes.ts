// Themes are CSS variable sets. The client applies one to the whole factory, and every page gets the same variables,
// so pages match the theme the user picked. Built-in themes live here; custom themes live in settings.json
// (`customThemes`), made in Settings > Theme or by the agent, and join the list after these.
export interface Theme {
  id: string;
  name: string;
  mode: "dark" | "light";
  vars: {
    bg: string;
    panel: string;
    raised: string;
    line: string;
    text: string;
    muted: string;
    faint: string;
    accent: string;
    accentSoft: string;
    /** Text on an accent background. */
    onAccent: string;
    ok: string;
    warn: string;
    bad: string;
    radius: string;
    sans: string;
    mono: string;
  };
}

const SANS = `"Inter", -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
const MONO = `"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace`;

export const THEMES: readonly Theme[] = [
  {
    id: "factory",
    name: "Factory",
    mode: "dark",
    vars: {
      bg: "#121212",
      panel: "#191919",
      raised: "#232323",
      line: "#2a2a2a",
      text: "#f4f4f2",
      muted: "#9a9a9a",
      faint: "#6a6a6a",
      accent: "#f386a1",
      accentSoft: "#3a1d26",
      onAccent: "#1a0a10",
      ok: "#57c48a",
      warn: "#f0a640",
      bad: "#e5675a",
      radius: "0px",
      sans: SANS,
      mono: MONO,
    },
  },
  {
    id: "midnight",
    name: "Midnight",
    mode: "dark",
    vars: {
      bg: "#0b1020",
      panel: "#10172e",
      raised: "#18213f",
      line: "#212b4f",
      text: "#e8ecff",
      muted: "#9aa3c7",
      faint: "#5f6890",
      accent: "#7aa2ff",
      accentSoft: "#1a2a5a",
      onAccent: "#07102a",
      ok: "#5fd3a6",
      warn: "#f5c26b",
      bad: "#ff7a85",
      radius: "10px",
      sans: SANS,
      mono: MONO,
    },
  },
  {
    id: "ember",
    name: "Ember",
    mode: "dark",
    vars: {
      bg: "#17120f",
      panel: "#1e1713",
      raised: "#2a201a",
      line: "#33271f",
      text: "#f6ede6",
      muted: "#b3a196",
      faint: "#7a6a60",
      accent: "#ff8a3d",
      accentSoft: "#3d2414",
      onAccent: "#1f0e03",
      ok: "#8bc34a",
      warn: "#ffc857",
      bad: "#ef5350",
      radius: "8px",
      sans: SANS,
      mono: MONO,
    },
  },
  {
    id: "terminal",
    name: "Terminal",
    mode: "dark",
    vars: {
      bg: "#050805",
      panel: "#091009",
      raised: "#0f1c0f",
      line: "#173017",
      text: "#c8f7c5",
      muted: "#7fbf7a",
      faint: "#4a7a46",
      accent: "#39ff88",
      accentSoft: "#0f3a1f",
      onAccent: "#021a0a",
      ok: "#39ff88",
      warn: "#ffd166",
      bad: "#ff5f56",
      radius: "0px",
      sans: MONO,
      mono: MONO,
    },
  },
  {
    id: "paper",
    name: "Paper",
    mode: "light",
    vars: {
      bg: "#f7f5f0",
      panel: "#ffffff",
      raised: "#f0ede6",
      line: "#e3dfd5",
      text: "#1d1c1a",
      muted: "#6b675f",
      faint: "#a29d92",
      accent: "#d9480f",
      accentSoft: "#fde3d6",
      onAccent: "#ffffff",
      ok: "#2f9e44",
      warn: "#c77c02",
      bad: "#e03131",
      radius: "6px",
      sans: SANS,
      mono: MONO,
    },
  },
  {
    id: "glacier",
    name: "Glacier",
    mode: "light",
    vars: {
      bg: "#f3f7fa",
      panel: "#ffffff",
      raised: "#e8eff5",
      line: "#d8e2ea",
      text: "#12202b",
      muted: "#557083",
      faint: "#93a6b4",
      accent: "#0f8fb8",
      accentSoft: "#d7eef7",
      onAccent: "#ffffff",
      ok: "#1f9d6b",
      warn: "#c98a0c",
      bad: "#d6455d",
      radius: "12px",
      sans: SANS,
      mono: MONO,
    },
  },
  {
    id: "synthwave",
    name: "Synthwave",
    mode: "dark",
    vars: {
      bg: "#140b24",
      panel: "#1b1030",
      raised: "#261742",
      line: "#33204f",
      text: "#f6e9ff",
      muted: "#b49ccf",
      faint: "#7a6496",
      accent: "#ff4fd8",
      accentSoft: "#3f1745",
      onAccent: "#1a0420",
      ok: "#3ef0c8",
      warn: "#ffd36e",
      bad: "#ff5c7a",
      radius: "6px",
      sans: SANS,
      mono: MONO,
    },
  },
  {
    id: "blueprint",
    name: "Blueprint",
    mode: "dark",
    vars: {
      bg: "#0b2545",
      panel: "#0f2d52",
      raised: "#143862",
      line: "#1f4a7a",
      text: "#e6f1ff",
      muted: "#9dbbe0",
      faint: "#5f82ad",
      accent: "#5ce1e6",
      accentSoft: "#10466a",
      onAccent: "#04202b",
      ok: "#7ee08a",
      warn: "#ffd166",
      bad: "#ff7b7b",
      radius: "0px",
      sans: SANS,
      mono: MONO,
    },
  },
];

export const DEFAULT_THEME = "factory";

// ---------------------------------------------------------------- custom themes

/** The colors a theme sets, in the order the editor shows them. */
export const THEME_COLORS = ["bg", "panel", "raised", "line", "text", "muted", "faint", "accent", "accentSoft", "onAccent", "ok", "warn", "bad"] as const;
export type ThemeColor = (typeof THEME_COLORS)[number];

/** A theme made in Settings > Theme or by the agent. Only hex colors, a radius in pixels and a font choice, so a value can
 * never break out of the CSS it is written into. */
export interface CustomTheme {
  /** Kebab-case, unique across built-in and custom themes. */
  id: string;
  name: string;
  mode: "dark" | "light";
  colors: Record<ThemeColor, string>;
  /** Corner radius in pixels, 0 to 24. */
  radius: number;
  /** The body font: sans (Inter) or mono (JetBrains Mono). */
  font: "sans" | "mono";
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** Why a custom theme is not valid, or undefined. */
export function customThemeError(t: CustomTheme): string | undefined {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(t.id ?? "")) return `Theme id "${t.id}" must be kebab-case: lowercase letters, digits and dashes.`;
  if (THEMES.some((b) => b.id === t.id)) return `"${t.id}" is a built-in theme; pick another id.`;
  if (!t.name?.trim()) return "A theme needs a name.";
  if (t.mode !== "dark" && t.mode !== "light") return 'mode must be "dark" or "light".';
  for (const key of THEME_COLORS) if (!HEX.test(t.colors?.[key] ?? "")) return `colors.${key} must be a hex color like #1a2b3c.`;
  if (!Number.isFinite(t.radius) || t.radius < 0 || t.radius > 24) return "radius must be 0 to 24 pixels.";
  if (t.font !== "sans" && t.font !== "mono") return 'font must be "sans" or "mono".';
  return undefined;
}

export function customToTheme(t: CustomTheme): Theme {
  return { id: t.id, name: t.name, mode: t.mode, vars: { ...t.colors, radius: `${Math.round(t.radius)}px`, sans: t.font === "mono" ? MONO : SANS, mono: MONO } };
}

/** A theme's values in custom form: where a new custom theme starts from. */
export function themeToCustom(t: Theme): Omit<CustomTheme, "id" | "name"> {
  const colors = Object.fromEntries(THEME_COLORS.map((k) => [k, t.vars[k]])) as Record<ThemeColor, string>;
  return { mode: t.mode, colors, radius: parseInt(t.vars.radius, 10) || 0, font: t.vars.sans === MONO ? "mono" : "sans" };
}

/** Every theme: built-in first, then custom. */
export const allThemes = (custom: readonly CustomTheme[] = []): Theme[] => [...THEMES, ...custom.map(customToTheme)];

export const themeById = (id: string | undefined, custom: readonly CustomTheme[] = []): Theme =>
  allThemes(custom).find((t) => t.id === id) ?? THEMES[0];

/** CSS custom properties for a theme, as `--name: value;` declarations. */
export function themeCss(theme: Theme): string {
  const v = theme.vars;
  return [
    `--bg:${v.bg}`,
    `--panel:${v.panel}`,
    `--raised:${v.raised}`,
    `--line:${v.line}`,
    `--text:${v.text}`,
    `--muted:${v.muted}`,
    `--faint:${v.faint}`,
    `--accent:${v.accent}`,
    `--accent-soft:${v.accentSoft}`,
    `--on-accent:${v.onAccent}`,
    `--ok:${v.ok}`,
    `--warn:${v.warn}`,
    `--bad:${v.bad}`,
    `--radius:${v.radius}`,
    `--sans:${v.sans}`,
    `--mono:${v.mono}`,
    `color-scheme:${theme.mode}`,
  ].join(";");
}
