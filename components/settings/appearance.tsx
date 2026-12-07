"use client";
/**
 * THE APPEARANCE APPLICATION (thin settings wave, 2026-09-19; theme wave,
 * 2026-11-04): the settings record's appearance section — the active
 * theme, the color overrides, the type knobs — applied as RUNTIME CSS
 * variables on <html>, plus the `dark`/`light` class the theme declares.
 *
 * Why variables and not className swaps: every seam the settings touch was
 * built token-first (--background, --font-prose, --lh-ink-strong, …), so
 * application is setProperty and nothing re-renders. First paint is the
 * layout's job: app/layout.tsx server-renders the theme's class and color
 * variables on <html> from the record, so no frame ever shows the wrong
 * theme; this provider owns every live switch after that.
 *
 * The provider is mounted at the ROOT LAYOUT level (like ActivityProvider):
 * every page picks appearance up on load. The settings page writes a
 * section, hands the new appearance here, and the vars move immediately.
 *
 * (The open-settings keyboard chord lives in components/keyboard-shortcuts.tsx
 * with the other navigations — mod+, pushes /settings from anywhere.)
 */

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useInsertionEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	BUILTIN_THEMES,
	DISCLOSURE_KINDS,
	effectiveColors,
	FACTORY_SETTINGS,
	resolveExpandByDefault,
	resolveTheme,
	themeVars,
	appearanceThemeVars,
	type AppearanceSettings,
	type RenderedMode,
	type Theme,
	type ThemeColors,
} from "@/src/core";
import { applyExpandByDefault } from "@/components/disclosure-store";

export const CHAT_WIDTH_REM = { comfortable: 46, wide: 72, full: null } as const;

/** The resolved, fully-concrete appearance view (delta + factory merged). */
export function resolveAppearance(delta: AppearanceSettings | undefined) {
	const f = FACTORY_SETTINGS.appearance;
	return {
		chatWidth: delta?.chatWidth ?? f.chatWidth,
		theme: delta?.theme ?? f.theme,
		background: delta?.background ?? f.background,
		colors: delta?.colors ?? f.colors,
		fontFamily: delta?.fontFamily ?? f.fontFamily,
		interfaceFontFamily: delta?.interfaceFontFamily ?? f.interfaceFontFamily,
		cornerRadius: delta?.cornerRadius ?? f.cornerRadius,
		contrast: delta?.contrast ?? f.contrast,
		proseFontSize: delta?.proseFontSize ?? f.proseFontSize,
		codeLigatures: delta?.codeLigatures ?? f.codeLigatures,
		sessionNameSerif: delta?.sessionNameSerif ?? f.sessionNameSerif,
		compactSessionList: delta?.compactSessionList ?? f.compactSessionList,
		transcriptMaxWidth: delta?.transcriptMaxWidth ?? f.transcriptMaxWidth,
		adaptiveQuestions: delta?.adaptiveQuestions ?? f.adaptiveQuestions,
		mdRendering: {
			headingWeight: delta?.mdRendering?.headingWeight ?? f.mdRendering.headingWeight,
			boldColor: delta?.mdRendering?.boldColor ?? f.mdRendering.boldColor,
			italicColor: delta?.mdRendering?.italicColor ?? f.mdRendering.italicColor,
		},
		expandByDefault: resolveExpandByDefault(delta?.expandByDefault),
	};
}

/** Escape a family as one CSS string, retaining a system fallback for unknown fonts. */
function fontStack(family: string): string {
	const quoted = family.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\n\r\f]/g, " ");
	// Keep explicitly saved bundled families available after the default changes.
	const normalized = family.toLowerCase();
	const bundled = normalized === "jetbrains mono" ? "var(--font-jetbrains), " : normalized === "source sans 3" ? "var(--font-sans3), " : normalized === "cmu serif" ? '"lh-cmu", ' : "";
	return `"${quoted}", ${bundled}ui-sans-serif, system-ui, sans-serif`;
}

/** Reading fonts the app ships itself (next/font in app/layout.tsx), by
 *  family name → the CSS variable carrying the bundled face. They work
 *  without being installed: an installed copy wins by name, the bundled
 *  one fills in otherwise. Exported for the font menu and tests. */
export const BUNDLED_READING_FONTS: Readonly<Record<string, string>> = {
	"JetBrains Mono": "var(--font-jetbrains)",
};

/** THE mapping: resolved appearance + active theme → the CSS variables to
 *  set on <html>. Colors: the theme with every override applied
 *  (core/themes.ts effectiveColors → themeVars). Type knobs: absent
 *  entries leave the stylesheet value in place. Pure — exported for tests. */
export function appearanceVars(
	a: ReturnType<typeof resolveAppearance>,
	theme: Theme = resolveTheme(a.theme),
): Record<string, string> {
	const vars: Record<string, string> = appearanceThemeVars(theme, a);
	if (a.fontFamily !== null) {
		vars["--font-prose"] = fontStack(a.fontFamily);
	}
	vars["--lh-prose-size"] = `${a.proseFontSize}px`;
	const chatWidthRem = CHAT_WIDTH_REM[a.chatWidth];
	vars["--lh-chat-max-width"] = chatWidthRem === null ? "100%" : chatWidthRem + "rem";
	if (a.interfaceFontFamily !== null) vars["--font-ui"] = fontStack(a.interfaceFontFamily);
	if (a.cornerRadius !== FACTORY_SETTINGS.appearance.cornerRadius) vars["--radius"] = `${a.cornerRadius}px`;
	vars["--lh-code-ligatures"] = a.codeLigatures ? "normal" : "none";
	if (a.sessionNameSerif) vars["--font-title"] = '"lh-cmu", serif';
	if (a.transcriptMaxWidth !== null) vars["--lh-transcript-max"] = `${a.transcriptMaxWidth}rem`;
	vars["--lh-heading-weight"] = String(a.mdRendering.headingWeight);
	return vars;
}

/** Pure: the previously-applied names ABSENT from the next var set —
 *  these get removeProperty so the factory stylesheet value returns.
 *  (Owner repro, fix wave: resets and toggle-backs never reverted because
 *  application only ever SET properties — the removal half was missing.)
 *  Exported for tests. */
export function staleVarNames(
	prevNames: readonly string[],
	nextVars: Record<string, string>,
): string[] {
	return prevNames.filter((n) => !(n in nextVars));
}

interface AppearanceContextValue {
	phone: boolean;
	/** Resolved appearance (the record's delta over the factory). */
	appearance: ReturnType<typeof resolveAppearance>;
	/** The raw record delta — what a section write composes onto. */
	delta: AppearanceSettings | undefined;
	/** The active theme's variant (the class on <html>). */
	resolvedMode: RenderedMode;
	/** The active theme (Default when the record's id is gone). */
	activeTheme: Theme;
	/** The active theme with every override applied — what is on screen. */
	colors: ThemeColors;
	/** Presets, then imported customs. */
	themes: Theme[];
	/** Re-read the catalog after an import or a removal. */
	refreshThemes: () => Promise<void>;
	/** Called by the settings page after a successful section PUT. */
	onAppearanceChange: (delta: AppearanceSettings | undefined) => void;
}

const DEFAULT_CONTEXT_THEME = resolveTheme(undefined);

const AppearanceContext = createContext<AppearanceContextValue>({
	phone: false,
	appearance: resolveAppearance(undefined),
	delta: undefined,
	resolvedMode: DEFAULT_CONTEXT_THEME.mode,
	activeTheme: DEFAULT_CONTEXT_THEME,
	colors: DEFAULT_CONTEXT_THEME.colors,
	themes: [...BUILTIN_THEMES],
	refreshThemes: async () => {},
	onAppearanceChange: () => {},
});

export function useAppearance() {
	return useContext(AppearanceContext);
}

export function AppearanceProvider({
	children,
	initialAppearance,
	initialTheme,
	phone = false,
}: {
	children: React.ReactNode;
	phone?: boolean;
	/** The record's appearance delta, read server-side by the layout. */
	initialAppearance: AppearanceSettings | undefined;
	/** The active theme the layout resolved (a custom one included). */
	initialTheme: Theme;
}) {
	const [delta, setDelta] = useState<AppearanceSettings | undefined>(initialAppearance);
	const [themes, setThemes] = useState<Theme[]>(() =>
		initialTheme.builtin ? [...BUILTIN_THEMES] : [...BUILTIN_THEMES, initialTheme],
	);
	const appliedRef = useRef<string>("");
	const appearance = useMemo(() => resolveAppearance(delta), [delta]);
	const activeTheme = useMemo(
		() => resolveTheme(appearance.theme, themes.filter((t) => !t.builtin)),
		[appearance.theme, themes],
	);
	const mode = activeTheme.mode;
	const colors = useMemo(() => effectiveColors(activeTheme, appearance), [activeTheme, appearance]);

	// The mode lives on <html> as a class, for every `.dark`/`.light` rule
	// and variant. A LAYOUT effect (the vars below apply earlier): descendants'
	// passive effects run after it, so anything reading computed tokens
	// (the graph canvas) sees the new mode, and the swap lands before paint.
	useLayoutEffect(() => {
		const root = document.documentElement;
		root.classList.toggle("dark", mode === "dark");
		root.classList.toggle("light", mode === "light");
	}, [mode, initialTheme.mode]);

	// The vars apply on every change — stringified as the change signal.
	const vars = useMemo(() => appearanceVars(appearance, activeTheme), [appearance, activeTheme]);
	// A refreshed server layout can rewrite <html>'s class/style while the
	// mounted provider retains a newer local save. Reapply that live state
	// when the server-rendered palette changes, even within the same mode.
	const serverKey = JSON.stringify(themeVars(effectiveColors(initialTheme, initialAppearance), initialTheme.mode));
	const key = useMemo(() => JSON.stringify([vars, serverKey]), [vars, serverKey]);
	// REMOVAL is half the job (owner repro, fix wave): a later write that
	// OMITS a var (empty font = factory, serif toggle back on) must clear
	// the previously-set inline value or the stale one wins forever. Every
	// name this effect has ever set is tracked; names absent from the new
	// set are removed so the stylesheet value returns.
	// An INSERTION effect: it runs before every layout effect of the
	// commit, descendants' included, so a descendant measuring text in a
	// layout effect (the adaptive question layout) already sees the new
	// font and sizes rather than the previous ones.
	const appliedNamesRef = useRef<Set<string> | null>(null);
	useInsertionEffect(() => {
		const root = document.documentElement;
		if (appliedNamesRef.current === null) {
			const seeded = new Set<string>(Object.keys(appearanceThemeVars(initialTheme, initialAppearance)));
			for (let i = 0; i < root.style.length; i++) {
				const prop = root.style[i];
				if (prop?.startsWith("--")) seeded.add(prop);
			}
			appliedNamesRef.current = seeded;
		}
		if (appliedRef.current === key) return;
		appliedRef.current = key;
		for (const name of staleVarNames([...appliedNamesRef.current], vars)) {
			root.style.removeProperty(name);
			appliedNamesRef.current.delete(name);
		}
		for (const [name, value] of Object.entries(vars)) {
			root.style.setProperty(name, value);
			appliedNamesRef.current.add(name);
		}
	}, [key, vars, initialTheme, initialAppearance]);

	// A changed Start expanded switch becomes the state of every block of
	// its kind, replacing any keyboard toggle of that kind.
	const expandByDefault = appearance.expandByDefault;
	const appliedExpandRef = useRef(expandByDefault);
	useEffect(() => {
		for (const kind of DISCLOSURE_KINDS) {
			if (expandByDefault[kind] !== appliedExpandRef.current[kind]) applyExpandByDefault(kind, expandByDefault[kind]);
		}
		appliedExpandRef.current = expandByDefault;
	}, [expandByDefault]);

	// The desktop shell's native chrome (window background, Windows/Linux
	// control overlay) and mobile browser/PWA theme-color follow the active theme.
	const background = colors.background;
	useEffect(() => {
		window.lh?.setAppearance?.({ mode, background });
		if (typeof document === "undefined") return;
		const existing = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
		if (existing.length > 0) {
			for (const tag of existing) {
				tag.removeAttribute("media");
				tag.setAttribute("content", background);
			}
		} else {
			const meta = document.createElement("meta");
			meta.name = "theme-color";
			meta.content = background;
			document.head.appendChild(meta);
		}
	}, [mode, background]);

	const refreshThemes = useCallback(async () => {
		try {
			const res = await fetch("/api/themes");
			if (!res.ok) return;
			const body = (await res.json()) as { themes?: Theme[] };
			if (Array.isArray(body.themes)) setThemes(body.themes);
		} catch {
			/* the presets stay — not worth a crash */
		}
	}, []);

	// One catalog read per app load (the imported customs).
	useEffect(() => {
		void refreshThemes();
	}, [refreshThemes]);

	// The desktop and the web service are separate processes reading the same
	// store. Refresh inherited values while the phone is in use and on resume.
	const saveRevision = useRef(0);
	useEffect(() => {
		if (!phone) return;
		let active = true;
		let inFlight = false;
		const synchronize = async () => {
			if (document.visibilityState === "hidden" || inFlight) return;
			inFlight = true;
			const revision = saveRevision.current;
			try {
				const response = await fetch("/api/settings?view=appearance", { cache: "no-store" });
				if (!response.ok) return;
				const body = await response.json() as { appearance?: AppearanceSettings; customThemes: Theme[] };
				if (!active || revision !== saveRevision.current || !Array.isArray(body.customThemes)) return;
				setDelta(previous => JSON.stringify(previous) === JSON.stringify(body.appearance) ? previous : body.appearance);
				const catalog = [...BUILTIN_THEMES, ...body.customThemes];
				setThemes(previous => JSON.stringify(previous) === JSON.stringify(catalog) ? previous : catalog);
			} catch { /* Keep the last appearance when offline. */ }
			finally { inFlight = false; }
		};
		const timer = window.setInterval(synchronize, 5000);
		window.addEventListener("pageshow", synchronize);
		document.addEventListener("visibilitychange", synchronize);
		return () => {
			active = false;
			window.clearInterval(timer);
			window.removeEventListener("pageshow", synchronize);
			document.removeEventListener("visibilitychange", synchronize);
		};
	}, [phone]);

	const onAppearanceChange = useCallback((next: AppearanceSettings | undefined) => {
		// There is no startup settings GET to race this save: the layout
		// seeds the record synchronously into the provider's initial state.
		saveRevision.current++;
		setDelta(next);
	}, []);

	const value = useMemo(
		() => ({ phone, appearance, delta, resolvedMode: mode, activeTheme, colors, themes, refreshThemes, onAppearanceChange }),
		[phone, appearance, delta, mode, activeTheme, colors, themes, refreshThemes, onAppearanceChange],
	);
	return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}
