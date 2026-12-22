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

// ---------------------------------------------------------------- member themes (Level 3)

/** Palette slots: four colors per theme that sit well together. slot-1 is the theme's own accent. */
export const PALETTE_SLOTS = ["slot-1", "slot-2", "slot-3", "slot-4"] as const;
export type PaletteSlot = (typeof PALETTE_SLOTS)[number];

/** A member's subtle variant of the team theme: its accent (a hex color or a palette slot) and how far surfaces lean toward it. */
export interface MemberThemeVariant {
  accent: string;
  tint: number;
}

export const DEFAULT_MEMBER_TINT = 0.05;
export const MAX_MEMBER_TINT = 0.1;

/** Each built-in theme's palette, slot-1 first: hues spread apart, close to the accent's lightness and chroma, clear of
 * the theme's ok, warn and bad hues so status colors stay distinct. */
const PALETTES: Record<string, [string, string, string, string]> = {
  factory: ["#f386a1", "#0dc4cc", "#71afff", "#c196f1"],
  midnight: ["#7aa2ff", "#04bdbd", "#ba8ded", "#e47eba"],
  ember: ["#ff8a3d", "#06c5cd", "#7daeff", "#e285e7"],
  terminal: ["#39ff88", "#15f4fe", "#b59aff", "#ff96d3"],
  paper: ["#d9480f", "#008287", "#3f6de6", "#a651c9"],
  glacier: ["#0f8fb8", "#00827d", "#716bb7", "#9f5f9a"],
  synthwave: ["#ff4fd8", "#08b8ce", "#70a1fe", "#b188ff"],
  blueprint: ["#5ce1e6", "#9bbefe", "#d1a8ff", "#f99bd1"],
};

type Rgb = [number, number, number];
type Lab = [number, number, number];
type Lch = [number, number, number];

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** #rgb, #rrggbb or #rrggbbaa as sRGB 0 to 1 (alpha dropped). */
function parseHex(hex: string): Rgb {
  let h = hex.trim().replace(/^#/, "").toLowerCase();
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  h = h.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;
}

function toHex(rgb: Rgb): string {
  return `#${rgb.map((c) => Math.round(clamp(c, 0, 1) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** A hex color as lowercase #rrggbb. */
const normHex = (hex: string) => toHex(parseHex(hex));

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function rgbToOklab(rgb: Rgb): Lab {
  const [r, g, b] = rgb.map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab to sRGB 0 to 1, unclamped: a value outside 0 to 1 is out of gamut. */
function oklabToRgb([L, a, b]: Lab): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(fromLinear) as Rgb;
}

const labToLch = ([L, a, b]: Lab): Lch => [L, Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360];
const lchToLab = ([L, C, h]: Lch): Lab => [L, C * Math.cos((h * Math.PI) / 180), C * Math.sin((h * Math.PI) / 180)];
const inGamut = (rgb: Rgb) => rgb.every((c) => c >= -1e-4 && c <= 1 + 1e-4);

const hexToLch = (hex: string): Lch => labToLch(rgbToOklab(parseHex(hex)));

/** An OKLCH color as hex, its chroma reduced until it fits sRGB. */
function lchToHex([L, C, h]: Lch): string {
  const l = clamp(L, 0, 1);
  if (inGamut(oklabToRgb(lchToLab([l, C, h])))) return toHex(oklabToRgb(lchToLab([l, C, h])));
  let lo = 0;
  let hi = C;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut(oklabToRgb(lchToLab([l, mid, h])))) lo = mid;
    else hi = mid;
  }
  return toHex(oklabToRgb(lchToLab([l, lo, h])));
}

function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map(toLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio of two hex colors, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const HEX_ACCENT = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const isSlot = (accent: string): accent is PaletteSlot => (PALETTE_SLOTS as readonly string[]).includes(accent);

/** Why a member accent is not valid ("#0f8f7e" or "slot-1".."slot-4"), or undefined. */
export function memberAccentError(accent: string): string | undefined {
  if (typeof accent === "string" && (isSlot(accent) || HEX_ACCENT.test(accent))) return undefined;
  return `Member accent "${accent}" must be a hex color like #0f8f7e, or a palette slot: slot-1, slot-2, slot-3 or slot-4.`;
}

/** The onAccent and accentSoft a member accent gets: the base theme's own, turned to the new accent's hue at the same
 * lightness and chroma. */
function accentPartners(base: Theme, accent: string): { onAccent: string; accentSoft: string } {
  const [, , h] = hexToLch(accent);
  const on = hexToLch(base.vars.onAccent);
  const soft = hexToLch(base.vars.accentSoft);
  return { onAccent: lchToHex([on[0], on[1], h]), accentSoft: lchToHex([soft[0], soft[1], h]) };
}

/** Lean a surface toward the accent by `t` in OKLab, keeping each guard (a foreground and its minimum contrast) met:
 * the lightness shift gives way first, then the hue shift. */
function tintSurface(surface: string, accent: string, t: number, guards: { fg: string; min: number }[]): string {
  const s = rgbToOklab(parseHex(surface));
  const a = rgbToOklab(parseHex(accent));
  const at = (lightness: number, hue: number) =>
    toHex(oklabToRgb([s[0] + (a[0] - s[0]) * lightness, s[1] + (a[1] - s[1]) * hue, s[2] + (a[2] - s[2]) * hue]));
  const ok = (hex: string) => guards.every((g) => contrastRatio(g.fg, hex) >= g.min);
  for (let i = 10; i >= 0; i--) {
    const hex = at((t * i) / 10, t);
    if (ok(hex)) return hex;
  }
  for (let i = 9; i >= 0; i--) {
    const hex = at(0, (t * i) / 10);
    if (ok(hex)) return hex;
  }
  return surface;
}

/** The variant's colors for one accent: partners, then surfaces leaning toward it. */
function variantColors(base: Theme, accent: string, tint: number): Theme["vars"] {
  const v = base.vars;
  const guards = (surface: string) => [
    { fg: v.text, min: 4.5 },
    ...(contrastRatio(v.muted, surface) >= 4.5 ? [{ fg: v.muted, min: 4.5 }] : []),
  ];
  const tinted = (key: "bg" | "panel" | "raised") => tintSurface(v[key], accent, tint, guards(v[key]));
  return {
    ...v,
    accent,
    ...accentPartners(base, accent),
    bg: tinted("bg"),
    panel: tinted("panel"),
    raised: tinted("raised"),
    line: tintSurface(v.line, accent, tint, []),
  };
}

/** Nudge an accent's OKLCH lightness, away from its onAccent, until onAccent on it reads at 4.5 and it stands out from
 * the (tinted) background at 3. */
function fitAccent(base: Theme, accent: string, tint: number): Theme["vars"] {
  const [L, C, h] = hexToLch(accent);
  const up = hexToLch(base.vars.onAccent)[0] < L;
  let vars = variantColors(base, accent, tint);
  for (let step = 1; step <= 60; step++) {
    if (contrastRatio(vars.onAccent, vars.accent) >= 4.5 && contrastRatio(vars.accent, vars.bg) >= 3) break;
    const next = L + (up ? 1 : -1) * 0.01 * step;
    if (next < 0 || next > 1) break;
    vars = variantColors(base, lchToHex([next, C, h]), tint);
  }
  return vars;
}

/** The theme's four palette colors, slot-1 first. Built-ins carry a fixed palette; a custom theme gets one derived by
 * rotating its accent's hue by about 0, 150, 270 and 40 degrees in OKLCH, same lightness and chroma, then adjusted for
 * contrast. slot-1 is always the theme's own accent. */
export function themePalette(theme: Theme): [string, string, string, string] {
  const own = normHex(theme.vars.accent);
  const fixed = THEMES.some((t) => t.id === theme.id) ? PALETTES[theme.id] : undefined;
  if (fixed) return [own, fixed[1], fixed[2], fixed[3]];
  const [L, C, h] = hexToLch(own);
  const rotated = [150, 270, 40].map((turn) => fitAccent(theme, lchToHex([L, C, (h + turn) % 360]), DEFAULT_MEMBER_TINT).accent);
  return [own, rotated[0], rotated[1], rotated[2]];
}

/** The hex a variant's accent resolves to in this theme: a slot's palette color, a valid hex as given (lowercase
 * #rrggbb), anything else the theme's own accent. */
export function resolveAccent(theme: Theme, accent: string): string {
  if (isSlot(accent)) return themePalette(theme)[PALETTE_SLOTS.indexOf(accent)];
  if (typeof accent === "string" && HEX_ACCENT.test(accent)) return normHex(accent);
  return normHex(theme.vars.accent);
}

/** A member's variant of the team theme: the same theme with the member's accent, and bg, panel, raised and line leaning
 * toward it by `tint` (0 to MAX_MEMBER_TINT). Text, status colors, radius, fonts and mode never change, and text keeps
 * its contrast. The theme's own accent returns the theme unchanged, so the Lead on slot-1 looks exactly like it. */
export function memberTheme(base: Theme, variant: MemberThemeVariant): Theme {
  const accent = resolveAccent(base, variant.accent);
  if (accent === normHex(base.vars.accent)) return base;
  const tint = clamp(Number.isFinite(variant.tint) ? variant.tint : DEFAULT_MEMBER_TINT, 0, MAX_MEMBER_TINT);
  return { ...base, vars: fitAccent(base, accent, tint) };
}
