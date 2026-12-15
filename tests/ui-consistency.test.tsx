import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { BUILTIN_THEMES, themeVars } from "../src/core/index.ts";
import { CONFIDENCE_COLORS, confidenceRailStyle } from "../components/confidence-rail.tsx";

describe("UI & theme consistency (check-bad-ui)", () => {
	it("emits contrasting --destructive-foreground for every built-in dark and light theme", () => {
		for (const theme of BUILTIN_THEMES) {
			const vars = themeVars(theme.colors, theme.mode);
			assert.ok(
				vars["--destructive-foreground"] === "#000000" || vars["--destructive-foreground"] === "#ffffff",
				`${theme.id} emits valid contrasting --destructive-foreground`,
			);
		}
		// Dark crimson (Catppuccin Latte #d20f39) gets crisp white text; pastel pink (Mocha #f38ba8) gets dark text.
		const latte = BUILTIN_THEMES.find((t) => t.id === "catppuccin-latte")!;
		const mocha = BUILTIN_THEMES.find((t) => t.id === "catppuccin-mocha")!;
		assert.equal(themeVars(latte.colors, latte.mode)["--destructive-foreground"], "#ffffff");
		assert.equal(themeVars(mocha.colors, mocha.mode)["--destructive-foreground"], "#000000");
	});

	it("eliminates hardcoded raw palette classes in button, server-events, plan-block, and confidence-rail", () => {
		const buttonSrc = readFileSync("components/ui/button.tsx", "utf8");
		assert.ok(buttonSrc.includes("text-destructive-foreground"), "destructive button reads semantic foreground token");
		assert.ok(!buttonSrc.includes("bg-destructive text-white"), "destructive button does not hardcode text-white");

		const serverEventsSrc = readFileSync("components/server-events.tsx", "utf8");
		assert.ok(serverEventsSrc.includes("bg-warning"), "connection status pulse uses semantic bg-warning");
		assert.ok(!serverEventsSrc.includes("bg-amber-500"), "connection status pulse removes hardcoded bg-amber-500");

		const planBlockSrc = readFileSync("components/plan-block.tsx", "utf8");
		assert.ok(planBlockSrc.includes("fill-warning/25"), "plan glow uses semantic fill-warning/25");
		assert.ok(!planBlockSrc.includes("fill-yellow-400/25"), "plan glow removes hardcoded fill-yellow-400/25");

		for (const color of CONFIDENCE_COLORS) {
			assert.ok(!color.startsWith("#"), `confidence stop ${color} derives from theme variables instead of hardcoded hex`);
			assert.ok(color.includes("var(--lh-"), `confidence stop ${color} references --lh-* semantic tokens`);
		}
		assert.ok(String(confidenceRailStyle(50).backgroundImage).includes("var(--lh-warning)"));
	});

	it("seeds AppearanceProvider appliedNamesRef from SSR inline vars so switching themes/contrast clears stale tokens", () => {
		const appearanceSrc = readFileSync("components/settings/appearance.tsx", "utf8");
		assert.ok(
			appearanceSrc.includes("Object.keys(appearanceThemeVars(initialTheme, initialAppearance))") &&
				appearanceSrc.includes('prop?.startsWith("--")'),
			"AppearanceProvider seeds appliedNamesRef with SSR theme and inline CSS variables",
		);
	});

	it("unifies floating pill controls, removes arbitrary radii, and harmonizes typography", () => {
		const homeSrc = readFileSync("components/home.tsx", "utf8");
		const chatSrc = readFileSync("components/chat.tsx", "utf8");
		const newSessionSrc = readFileSync("components/new-session.tsx", "utf8");
		const setupCtaSrc = readFileSync("components/setup-cta.tsx", "utf8");
		const graphViewSrc = readFileSync("components/graph-view.tsx", "utf8");
		const notesImportSrc = readFileSync("components/notes-import.tsx", "utf8");
		const attachSrc = readFileSync("components/attach-files-button.tsx", "utf8");
		const pluginDockSrc = readFileSync("components/plugin-question-dock.tsx", "utf8");
		const sessionHeaderSrc = readFileSync("components/session-header.tsx", "utf8");
		const globalsCss = readFileSync("app/globals.css", "utf8");

		for (const [name, src] of [
			["home.tsx", homeSrc],
			["chat.tsx", chatSrc],
			["new-session.tsx", newSessionSrc],
		] as const) {
			assert.ok(
				src.includes('data-testid="setup-cta"') && src.includes("rounded-full border border-control-edge bg-control"),
				`${name} setup CTA uses unified floating pill styling`,
			);
		}
		assert.ok(setupCtaSrc.includes("rounded-full bg-action"), "ZeroKeysPill uses unified floating pill radius");
		assert.ok(graphViewSrc.includes("rounded-full border border-control-edge bg-control"), "Sources/Fit use unified floating pill styling");
		assert.ok(notesImportSrc.includes("rounded-full border border-control-edge bg-control"), "Extract files uses unified floating pill styling");

		assert.ok(!attachSrc.includes("rounded-[10px]"), "attach button avoids arbitrary rounded-[10px]");
		assert.ok(!pluginDockSrc.includes("rounded-[6px]"), "plugin question submit avoids arbitrary rounded-[6px]");
		assert.ok(
			sessionHeaderSrc.includes("font-title text-sm leading-5") && !sessionHeaderSrc.includes("font-title text-base"),
			"SessionTitle stays balanced at text-sm across MacBook and iPhone",
		);

		assert.ok(globalsCss.includes("font-size: 0.875em;"), "inline code uses optically matched 0.875em scale");
		assert.match(globalsCss, /\.lh-prose :where\(h1, \[data-lh-md-heading="1"\]\)\s*\{\s*font-size: 1\.375em;/,
			"rendered and editable prose share the restrained heading scale");
		assert.ok(globalsCss.includes("--lh-shadow-float:") && globalsCss.includes("--lh-shadow-dock:"), "light/dark semantic elevation shadows are tokenized");
	});

	it("scopes the inline baseline pass to phone Markdown, leaving block math and code alone", () => {
		const css = readFileSync("app/globals.css", "utf8");
		const mobile = css.match(/@media \(width < 768px\), \(pointer: coarse\) and \(height < 768px\)\s*\{([\s\S]*?)\n\}/)?.[1];
		assert.ok(mobile, "optical adjustments apply to narrow and landscape phones");
		assert.ok(mobile.includes("html:not(.lh-electron) :is(.lh-prose, .lh-reasoning-markdown)"));
		assert.match(mobile, /\[data-streamdown="inline-code"\][^{]*\{\s*vertical-align: baseline;\s*font-size: 0\.96em;/);
		assert.match(mobile, /& \.lh-nobreak[^{]*\{\s*vertical-align: baseline;\s*line-height: inherit;/);
		assert.match(mobile, /& :not\(\.katex-display\) > \.katex\s*\{[^}]*font-size: 1\.15em;\s*vertical-align: baseline;/);
		assert.match(css, /\.lh-nobreak:has\(\.katex\)\s*\)[^{]*\{\s*display: inline-flex;\s*align-items: baseline;/, "the shared wrap container aligns formulas even outside the phone rule");
		assert.match(css, /\.lh-nobreak:has\(\.lh-inline-number\):not\(:has\(\.katex, \[data-streamdown="inline-code"\]\)\)\s*\{\s*display: inline;/,
			"number-only groups stay inline at the prose baseline");
		assert.ok(!mobile.includes('[data-streamdown="code-block"]'));
		assert.ok(readFileSync("components/ai-elements/reasoning.tsx", "utf8").includes('className="lh-reasoning-markdown"'));
	});
});
