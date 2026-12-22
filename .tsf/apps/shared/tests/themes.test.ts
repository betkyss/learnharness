import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_MEMBER_TINT,
  MAX_MEMBER_TINT,
  PALETTE_SLOTS,
  THEMES,
  contrastRatio,
  customToTheme,
  memberAccentError,
  memberTheme,
  resolveAccent,
  themePalette,
  type CustomTheme,
  type Theme,
} from "../src/themes.ts";

const UNCHANGED = ["text", "muted", "faint", "ok", "warn", "bad", "radius", "sans", "mono"] as const;

/** Every check a member variant must pass. slot-1 is the base theme itself, so only the slots that change colors are
 * held to onAccent at 4.5: paper and glacier ship white on an accent below 4.5, and slot-1 must keep them as they are. */
function checkVariant(base: Theme, variant: Theme, label: string) {
  const v = variant.vars;
  assert.equal(variant.id, base.id, `${label}: id`);
  assert.equal(variant.name, base.name, `${label}: name`);
  assert.equal(variant.mode, base.mode, `${label}: mode`);
  for (const key of UNCHANGED) assert.equal(v[key], base.vars[key], `${label}: ${key} never changes`);
  for (const surface of ["bg", "panel", "raised"] as const) {
    const ratio = contrastRatio(v.text, v[surface]);
    assert.ok(ratio >= 4.5, `${label}: text on ${surface} is ${ratio.toFixed(2)}`);
  }
  for (const surface of ["bg", "panel", "raised"] as const)
    if (contrastRatio(base.vars.muted, base.vars[surface]) >= 4.5) {
      const ratio = contrastRatio(v.muted, v[surface]);
      assert.ok(ratio >= 4.5, `${label}: muted on ${surface} passed in the base theme and is ${ratio.toFixed(2)} here`);
    }
  const on = contrastRatio(v.onAccent, v.accent);
  assert.ok(on >= 4.5, `${label}: onAccent on accent is ${on.toFixed(2)}`);
  const stands = contrastRatio(v.accent, v.bg);
  assert.ok(stands >= 3, `${label}: accent on bg is ${stands.toFixed(2)}`);
}

test("member themes: every built-in theme and palette slot keeps text readable, at the default tint and the most", () => {
  for (const base of THEMES)
    for (const slot of PALETTE_SLOTS.slice(1))
      for (const tint of [DEFAULT_MEMBER_TINT, MAX_MEMBER_TINT]) checkVariant(base, memberTheme(base, { accent: slot, tint }), `${base.id} ${slot} tint ${tint}`);
});

test("member themes: slot-1 is the base theme unchanged, at any tint", () => {
  for (const base of THEMES)
    for (const tint of [0, DEFAULT_MEMBER_TINT, MAX_MEMBER_TINT, 0.5]) assert.equal(memberTheme(base, { accent: "slot-1", tint }), base, `${base.id} at ${tint}`);
  // The theme's own accent as a hex is slot-1 too.
  assert.equal(memberTheme(THEMES[0], { accent: THEMES[0].vars.accent.toUpperCase(), tint: 0.08 }), THEMES[0]);
});

test("member themes: each built-in palette holds four distinct colors, slot-1 the theme's accent", () => {
  for (const base of THEMES) {
    const palette = themePalette(base);
    assert.equal(palette.length, 4);
    assert.equal(palette[0], base.vars.accent, `${base.id} slot-1`);
    assert.equal(new Set(palette).size, 4, `${base.id} palette is distinct`);
    for (const hex of palette) assert.match(hex, /^#[0-9a-f]{6}$/);
    PALETTE_SLOTS.forEach((slot, i) => assert.equal(resolveAccent(base, slot), palette[i]));
  }
});

test("member themes: a variant changes the accent and leans the surfaces toward it", () => {
  const base = THEMES.find((t) => t.id === "paper")!;
  const v = memberTheme(base, { accent: "slot-2", tint: DEFAULT_MEMBER_TINT }).vars;
  assert.notEqual(v.accent, base.vars.accent);
  assert.notEqual(v.accentSoft, base.vars.accentSoft);
  for (const surface of ["bg", "panel", "raised", "line"] as const) assert.notEqual(v[surface], base.vars[surface], `${surface} leans toward the accent`);
  // A tint of 0 keeps the surfaces and still changes the accent.
  const flat = memberTheme(base, { accent: "slot-2", tint: 0 }).vars;
  for (const surface of ["bg", "panel", "raised", "line"] as const) assert.equal(flat[surface], base.vars[surface]);
  assert.equal(flat.accent, v.accent);
});

test("member themes: a hex accent resolves, an invalid one falls back to the theme's accent", () => {
  const base = THEMES[0];
  assert.equal(resolveAccent(base, "#0F8F7E"), "#0f8f7e");
  assert.equal(resolveAccent(base, "#abc"), "#aabbcc");
  assert.equal(resolveAccent(base, "teal"), base.vars.accent);
  assert.equal(resolveAccent(base, "slot-9"), base.vars.accent);
  assert.equal(resolveAccent(base, "#12345"), base.vars.accent);
  assert.equal(memberTheme(base, { accent: "nope", tint: 0.1 }), base);
  checkVariant(base, memberTheme(base, { accent: "#0f8f7e", tint: 0.05 }), "factory #0f8f7e");
  // A hex too dark for the dark theme's onAccent is nudged lighter until it reads.
  const dark = memberTheme(base, { accent: "#202060", tint: 0.05 });
  checkVariant(base, dark, "factory #202060");
});

test("member themes: memberAccentError accepts hex colors and slots, and refuses the rest with the fix", () => {
  for (const ok of ["#0f8f7e", "#ABC", "slot-1", "slot-2", "slot-3", "slot-4"]) assert.equal(memberAccentError(ok), undefined, ok);
  for (const bad of ["slot-5", "teal", "#12", "0f8f7e", "", "#0f8f7e80"]) {
    const message = memberAccentError(bad);
    assert.ok(message && /hex color/.test(message) && /slot-1/.test(message), `${bad}: ${message}`);
    assert.ok(!/[|·]/.test(message!), "no pipes or middle dots");
  }
});

test("member themes: a tint above the most clamps to it, and a missing one takes the default", () => {
  for (const base of THEMES) {
    const most = memberTheme(base, { accent: "slot-3", tint: MAX_MEMBER_TINT });
    assert.deepEqual(memberTheme(base, { accent: "slot-3", tint: 0.4 }), most, base.id);
    assert.deepEqual(memberTheme(base, { accent: "slot-3", tint: Number.NaN }), memberTheme(base, { accent: "slot-3", tint: DEFAULT_MEMBER_TINT }), base.id);
  }
});

test("member themes: a custom theme gets a derived palette, slot-1 its accent, and its variants stay readable", () => {
  const customs: CustomTheme[] = [
    {
      id: "forest",
      name: "Forest",
      mode: "dark",
      colors: {
        bg: "#0f1a14",
        panel: "#14231a",
        raised: "#1b2e22",
        line: "#233a2c",
        text: "#e6f2ea",
        muted: "#9db8a6",
        faint: "#5f7a68",
        accent: "#7bd88f",
        accentSoft: "#1d3a26",
        onAccent: "#06180c",
        ok: "#7bd88f",
        warn: "#f2c46d",
        bad: "#ef6f6c",
      },
      radius: 8,
      font: "sans",
    },
    {
      id: "harbor",
      name: "Harbor",
      mode: "light",
      colors: {
        bg: "#f5f7fb",
        panel: "#ffffff",
        raised: "#eaeef5",
        line: "#d9e0ea",
        text: "#141a24",
        muted: "#4f5d70",
        faint: "#97a3b3",
        accent: "#2b6cb0",
        accentSoft: "#dde9f6",
        onAccent: "#ffffff",
        ok: "#2f855a",
        warn: "#b7791f",
        bad: "#c53030",
      },
      radius: 6,
      font: "mono",
    },
  ];
  for (const custom of customs) {
    const base = customToTheme(custom);
    const palette = themePalette(base);
    assert.equal(palette[0], custom.colors.accent, `${custom.id} slot-1`);
    assert.equal(new Set(palette).size, 4, `${custom.id} palette is distinct`);
    assert.equal(memberTheme(base, { accent: "slot-1", tint: 0.1 }), base);
    for (const slot of PALETTE_SLOTS.slice(1))
      for (const tint of [DEFAULT_MEMBER_TINT, MAX_MEMBER_TINT]) checkVariant(base, memberTheme(base, { accent: slot, tint }), `${custom.id} ${slot} tint ${tint}`);
  }
});
