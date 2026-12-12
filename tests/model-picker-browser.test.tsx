import assert from "node:assert/strict";
import { existsSync, globSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";
import puppeteer, { type Browser, type Page, type Viewport } from "puppeteer-core";
import { resolveChromeExecutablePath } from "../src/agent/subagents/headless.ts";
import type { ChatSettings, ModelCatalogEntry, ModelCatalogResponse, UserSettings } from "../src/core/index.ts";

const origin = "https://model-picker.test";
const chat = "/api/chats/picker-fixture";
const sharedId = "gemini-shared";
const antigravityModel = { provider: "antigravity", id: sharedId };
const strong = { model: { provider: "chatgpt", id: "gpt-6.2-astra" }, thinkingLevel: "medium", speed: "ultrafast" } as const;
const settings: UserSettings = { version: 1, models: { strong } };
const googleSelection: ChatSettings = { model: { provider: "google", id: sharedId }, thinkingLevel: "low" };

function model(provider: string, id: string, name: string, supportedLevels: ModelCatalogEntry["supportedLevels"]): ModelCatalogEntry {
	return { provider, id, name, supportedLevels, input: ["text"], reasoning: true, contextWindow: 32000, maxTokens: 4000, cost: null };
}

const catalog: ModelCatalogResponse = {
	models: [
		model("google", sharedId, "Studio Gemini Shared", ["low", "medium"]),
		model("google", "studio-flash", "Studio Flash", ["low"]),
		model("antigravity", sharedId, "Antigravity Gemini Shared", ["low", "high"]),
		model("antigravity", "acp-flash", "Antigravity Flash", ["low", "high"]),
		model("chatgpt", strong.model.id, "GPT Astra", ["low", "medium", "high"]),
		model("openrouter", "disconnected", "Disconnected Flash", ["high"]),
	],
	providers: [
		{ id: "google", keyPresent: true, envVar: "GOOGLE_API_KEY" },
		{ id: "antigravity", keyPresent: true, envVar: "" },
		{ id: "chatgpt", keyPresent: true, envVar: "" },
		{ id: "groq", keyPresent: true, envVar: "GROQ_API_KEY" },
		{ id: "openrouter", keyPresent: false, envVar: "OPENROUTER_API_KEY" },
	],
	defaults: strong,
	slots: { strong, cheap: null, vision: null },
	rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, pdfReader: null, sideQuestion: null },
};

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,"><link rel="stylesheet" href="/app.css"><script type="module" src="/picker.js"></script>
</head><body><main id="composer" style="position:fixed;right:24px;bottom:40px"></main></body></html>`;

function chromePath(): string | undefined {
	const system = process.env.LH_TEST_CHROME || process.env.CHROME_PATH || resolveChromeExecutablePath();
	if (system) return system;
	const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(
		process.platform === "darwin" ? join(homedir(), "Library", "Caches") : process.env.LOCALAPPDATA ?? process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"),
		"ms-playwright",
	);
	if (!existsSync(cache)) return undefined;
	const binaries = globSync([
		"chromium_headless_shell-*/*/{chrome-headless-shell,headless_shell}{,.exe}",
		"chromium-*/*/chrome{,.exe}",
		"chromium-*/*/*.app/Contents/MacOS/{Google Chrome for Testing,Chromium}",
	], { cwd: cache });
	const newest = binaries.sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
	return newest && join(cache, newest);
}

const browserPath = chromePath();
const browserPrerequisite = "Model picker tests require Chromium. Set LH_TEST_CHROME or CHROME_PATH to its executable.";
let browser: Browser;
let javascript: string;
let css: string;
const id = (value: string) => `[data-testid="${value}"]`;
const trigger = id("mobile-session-settings-trigger");
const desktopMenu = id("session-model-menu");
const sheet = id("mobile-session-sheet");
const search = id("model-search");
const refresh = id("model-catalog-refresh");
const shared = id(`model-option-${sharedId}`);
const wide: Viewport = { width: 1280, height: 800 };
const phone: Viewport = { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

async function openPage(t: TestContext, viewport: Viewport, initial = googleSelection, saveDelayMs = 0, refreshed?: ModelCatalogResponse): Promise<Page> {
	const context = await browser.createBrowserContext();
	t.after(() => context.close());
	const page = await context.newPage();
	page.setDefaultTimeout(15000);
	await page.setViewport(viewport);
	await page.setCacheEnabled(false);
	await page.setRequestInterception(true);

	let selection = initial;
	let currentCatalog = catalog;
	const unexpected: string[] = [];
	page.on("pageerror", error => unexpected.push(String(error)));
	page.on("request", async request => {
		const url = new URL(request.url());
		const route = `${request.method()} ${url.pathname}${url.search}`;
		const json = (body: unknown) => request.respond({ contentType: "application/json", body: JSON.stringify(body) });
		if (url.origin === origin) {
			switch (route) {
				case "GET /": return request.respond({ contentType: "text/html", body: html });
				case "GET /picker.js": return request.respond({ contentType: "text/javascript", body: javascript });
				case "GET /app.css": return request.respond({ contentType: "text/css", body: css });
				case "GET /api/models": return json(currentCatalog);
				case "POST /api/models": {
					if (!refreshed) break;
					currentCatalog = refreshed;
					return json({ outcome: "updated", catalog: currentCatalog });
				}
				case "GET /api/settings": return json({ settings });
				case `GET ${chat}?view=settings`: return json({ settings: selection });
				case `PUT ${chat}/settings`: {
					if (saveDelayMs) await delay(saveDelayMs);
					selection = JSON.parse((await request.fetchPostData())!) as ChatSettings;
					return json({ settings: selection });
				}
			}
		}
		unexpected.push(`${request.method()} ${url.href}`);
		await request.abort();
	});
	t.after(() => assert.deepEqual(unexpected, [], "Unexpected browser errors or requests"));
	await page.goto(origin);
	await page.waitForSelector(`${trigger}[aria-label*="${initial.thinkingLevel ?? strong.thinkingLevel}"]`, { visible: true });
	return page;
}

async function expectSave(page: Page, action: () => Promise<unknown>, settings: ChatSettings) {
	const [response] = await Promise.all([
		page.waitForResponse(r => r.url() === `${origin}${chat}/settings` && r.request().method() === "PUT"),
		action(),
	]);
	assert.deepEqual(await response.json(), { settings });
}

async function expectClosedSelection(page: Page, saved: ChatSettings) {
	const modelId = saved.model?.id ?? strong.model.id;
	const level = saved.thinkingLevel ?? strong.thinkingLevel;
	await page.waitForSelector(`${trigger}[aria-expanded="false"][aria-label*="${modelId}"][aria-label*="${level}"]`, { visible: true });
}

async function reloadFromServer(page: Page, saved: ChatSettings) {
	// On this reload alone, remove the saved SWR snapshot before React reads it.
	const clear = await page.evaluateOnNewDocument(() => sessionStorage.clear());
	try {
		const [response] = await Promise.all([
			page.waitForResponse(r => r.url() === `${origin}${chat}?view=settings` && r.request().method() === "GET"),
			page.reload(),
		]);
		assert.deepEqual(await response.json(), { settings: saved });
		await expectClosedSelection(page, saved);
	} finally {
		await page.removeScriptToEvaluateOnNewDocument(clear.identifier);
	}
}

function visibleOptions(page: Page, prefix: string): Promise<string[]> {
	return page.$$eval(`button[data-testid^="${prefix}"]`, (buttons, prefix) =>
		buttons.filter(button => button.checkVisibility({ visibilityProperty: true }))
			.map(button => button.getAttribute("data-testid")!.slice(prefix.length)), prefix);
}

async function expectPressed(page: Page, selector: string, pressed = true) {
	await page.waitForSelector(`${selector}[aria-pressed="${pressed}"]`, { visible: true });
}

function bounds(page: Page, selector: string) {
	return page.$eval(selector, element => {
		const { left, top, right, bottom } = element.getBoundingClientRect();
		return { left, top, right, bottom };
	});
}

async function tap(page: Page, button: string) {
	await page.waitForSelector(`${button}:enabled`, { visible: true });
	await page.tap(button);
}

async function tabTo(page: Page, panel: string, selector: string) {
	const controls = await page.$$eval(`${panel} :is(button, input, a[href], [tabindex="0"])`, elements => elements.length);
	for (let press = 1; press <= controls; press++) {
		await page.keyboard.press("Tab");
		const focus = await page.$eval(panel, (element, selector) => ({
			inside: element.contains(document.activeElement),
			modelRow: document.activeElement?.matches('button[data-testid^="model-option-"]'),
			atTarget: document.activeElement?.matches(selector),
		}), selector);
		assert.ok(focus.inside, "Tab stays inside the open picker");
		assert.equal(focus.modelRow, false, "Arrow keys navigate model results, Tab skips them");
		if (focus.atTarget) return press;
	}
	assert.fail(`Tab did not reach ${selector} in the open picker`);
}

async function expectPhoneStep(page: Page, step: "providers" | "models" | "thinking") {
	const selectors = {
		providers: 'button[data-testid^="model-provider-"]',
		models: search,
		thinking: 'button[data-testid^="thinking-option-"]',
	};
	await page.waitForSelector(`${sheet} ${selectors[step]}`, { visible: true });
	for (const [name, selector] of Object.entries(selectors)) {
		const visible = await page.$$eval(`${sheet} ${selector}`, elements => elements.some(element => element.checkVisibility()));
		assert.equal(visible, name === step, `Visibility of ${name} on the ${step} step`);
	}
	if (step !== "models") assert.deepEqual(await visibleOptions(page, "model-option-"), []);
}

describe("session model picker in Chromium", { skip: !browserPath && !process.env.CI && browserPrerequisite }, () => {
	before(async () => {
		assert.ok(browserPath, browserPrerequisite);
		const stylesheet = fileURLToPath(new URL("../app/globals.css", import.meta.url));
		const components = fileURLToPath(new URL("../components", import.meta.url));
		const entry = fileURLToPath(new URL("./fixtures/model-picker/page.tsx", import.meta.url));
		const [bundle, styles] = await Promise.all([
			build({
				entryPoints: [entry], bundle: true, minify: true, write: false, platform: "browser", format: "esm",
				define: { "process.env.NODE_ENV": '"production"' },
				// The core barrel also exports an unused server-side message fingerprint.
				plugins: [{ name: "tree-shake-node-crypto", setup(builder) {
					builder.onResolve({ filter: /^node:crypto$/ }, ({ path }) => ({ path, external: true, sideEffects: false }));
				} }],
			}),
			postcss([tailwind({ base: components })]).process(await readFile(stylesheet, "utf8"), { from: stylesheet }),
		]);
		javascript = bundle.outputFiles[0]!.text;
		css = styles.css;
		browser = await puppeteer.launch({ executablePath: browserPath, headless: true, args: ["--disable-background-networking"] });
	});
	after(async () => { await browser?.close(); });

	it("saves Antigravity's copy of a shared ID and its thinking level before closing, then restores both on desktop reload", async t => {
		const page = await openPage(t, wide);
		await page.click(trigger);
		await expectPressed(page, id("model-provider-google"));
		await expectPressed(page, shared);
		assert.match(await page.$eval(shared, button => button.textContent), /Studio Gemini Shared/);
		assert.deepEqual((await visibleOptions(page, "thinking-option-")).sort(), ["low", "medium"]);
		await page.locator(id("model-provider-antigravity")).click();
		await expectPressed(page, shared, false);
		assert.match(await page.$eval(shared, button => button.textContent), /Antigravity Gemini Shared/);
		await expectSave(page, () => page.click(shared), { model: antigravityModel, thinkingLevel: "low" });
		await expectPressed(page, shared);
		assert.deepEqual((await visibleOptions(page, "thinking-option-")).sort(), ["high", "low"]);
		assert.deepEqual(await visibleOptions(page, "session-speed-"), []);
		const saved: ChatSettings = { model: antigravityModel, thinkingLevel: "high" };
		await expectSave(page, () => page.locator(id("thinking-option-high")).click(), saved);
		await expectPressed(page, id("thinking-option-high"));

		await page.reload();
		await expectClosedSelection(page, saved);
		await reloadFromServer(page, saved);
		await page.click(trigger);
		await expectPressed(page, id("model-provider-antigravity"));
		await expectPressed(page, shared);
		assert.match(await page.$eval(shared, button => button.textContent), /Antigravity Gemini Shared/);
		await expectPressed(page, id("thinking-option-high"));
	});

	it("lays out three desktop columns, shows connected providers and saves the keyboard-selected search result", async t => {
		const page = await openPage(t, wide, googleSelection, 200);
		await page.click(trigger);
		await page.waitForSelector(`${search}:focus`, { visible: true });

		const [providers, models, thinking] = await Promise.all([
			bounds(page, `${desktopMenu} section[aria-label="Providers"]`),
			bounds(page, `${desktopMenu} section[aria-label="Models"]`),
			bounds(page, `${desktopMenu} section[aria-label="Thinking"]`),
		]);
		for (const rect of [providers, models, thinking]) {
			assert.ok(0 <= rect.left && rect.left < rect.right && rect.right <= wide.width, "Column fits horizontally");
			assert.ok(0 <= rect.top && rect.top < rect.bottom && rect.bottom <= wide.height, "Column fits vertically");
		}
		assert.ok(providers.right <= models.left && models.right <= thinking.left, "Providers, models and thinking appear left to right");
		assert.ok(Math.max(providers.top, models.top, thinking.top) < Math.min(providers.bottom, models.bottom, thinking.bottom), "Columns share a row");
		assert.deepEqual((await visibleOptions(page, "model-provider-")).sort(), ["antigravity", "chatgpt", "google", "groq"]);
		await page.keyboard.press("Tab");
		await page.waitForSelector(`${id("thinking-option-low")}:focus`);
		await tabTo(page, desktopMenu, id("model-provider-groq"));
		await page.keyboard.press("Enter");
		await expectPressed(page, id("model-provider-groq"));
		assert.deepEqual(await visibleOptions(page, "model-option-"), [], "A connected provider may have an empty catalog");
		await page.waitForSelector(`${desktopMenu} section[aria-label="Models"] ${refresh}`, { visible: true });

		await tabTo(page, desktopMenu, id("model-provider-antigravity"));
		await page.keyboard.press("Enter");
		await page.waitForSelector(`${search}:focus`, { visible: true });
		await page.keyboard.type("flash");
		assert.deepEqual(await visibleOptions(page, "model-option-"), ["acp-flash"]);
		await page.keyboard.down("Shift");
		await page.keyboard.press("Home");
		await page.keyboard.up("Shift");
		await page.keyboard.press("Backspace");
		const options = await visibleOptions(page, "model-option-");
		assert.deepEqual([...options].sort(), ["acp-flash", sharedId]);
		const second = options[1]!;
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		const selectedModel = { provider: "antigravity", id: second };
		await expectSave(page, () => page.keyboard.press("Enter"), { model: selectedModel, thinkingLevel: "low" });
		await expectPressed(page, id(`model-option-${second}`));
		await page.waitForSelector(`${id("thinking-option-low")}:enabled`);
		await page.keyboard.press("Tab");
		assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName),
			"thinking-option-low", "Tab reaches Thinking after the delayed model save");
		await page.keyboard.press("Tab");
		await page.waitForSelector(`${id("thinking-option-high")}:focus`);
		await expectSave(page, () => page.keyboard.press("Enter"), { model: selectedModel, thinkingLevel: "high" });
		await expectPressed(page, id("thinking-option-high"));
		await page.waitForSelector(`${id("thinking-option-high")}:enabled`);
		await tabTo(page, desktopMenu, id("model-provider-google"));
		await page.keyboard.press("Escape");
		await page.waitForSelector(`${trigger}[aria-expanded="false"]:focus`, { visible: true });
		await page.keyboard.press("Enter");
		await expectPressed(page, id(`model-option-${second}`));
		await page.waitForSelector(`${search}:focus`);
		const [first] = await visibleOptions(page, "model-option-");
		assert.ok(first);
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowUp");
		await expectSave(page, () => page.keyboard.press("Enter"), { model: { provider: "antigravity", id: first }, thinkingLevel: "high" });
	});

	it("lets Tab and arrows focus Refresh and native Enter refresh only from the action", async t => {
		const newer = model("google", "gemini-new", "Gemini New", ["low"]);
		const elsewhere = { ...newer, provider: "antigravity", name: "Antigravity New" };
		const initial: ChatSettings = { model: antigravityModel, thinkingLevel: "low" };
		const page = await openPage(t, wide, initial, 0, { ...catalog, models: [...catalog.models, newer, elsewhere] });
		const posts: string[] = [];
		page.on("request", request => { if (request.method() === "POST") posts.push(request.url()); });
		await page.click(trigger);
		assert.equal(await page.$(refresh), null);
		await page.click(id("model-provider-google"));
		await page.waitForSelector(`${search}:focus`, { visible: true });
		await page.keyboard.type(newer.id);
		await page.waitForSelector(refresh, { visible: true });
		await page.keyboard.press("Enter");
		await page.keyboard.press("Tab");
		await page.waitForSelector(`${refresh}:focus`);
		await page.keyboard.press("ArrowUp");
		await page.waitForSelector(`${search}:focus`);
		await page.keyboard.press("ArrowDown");
		await page.waitForSelector(`${refresh}:focus`);
		assert.deepEqual(posts, []);
		await page.keyboard.press("Enter");
		const row = id(`model-option-${newer.id}`);
		await page.waitForSelector(row, { visible: true });
		assert.deepEqual(posts, [`${origin}/api/models`]);
		assert.equal(await page.$eval(search, input => (input as HTMLInputElement).value), newer.id);
		assert.equal(await page.$(`${search}:focus`) !== null, true);
		assert.match(await page.$eval(row, button => button.textContent), /Gemini New/);
		assert.equal(await page.$(refresh), null);
	});

	it("walks the phone sheet with touch, searches one provider, goes back and restores the saved pair and level after reload", async t => {
		const page = await openPage(t, phone);
		const antigravity = id("model-provider-antigravity");
		const backToProviders = 'button[aria-label="Back to providers"]';
		const backToModels = 'button[aria-label="Back to models"]';
		await tap(page, trigger);
		await expectPhoneStep(page, "providers");
		await expectPressed(page, id("model-provider-google"));
		assert.deepEqual((await visibleOptions(page, "model-provider-")).sort(), ["antigravity", "chatgpt", "google", "groq"]);
		assert.deepEqual(await bounds(page, sheet), { left: 0, top: 0, right: phone.width, bottom: phone.height });

		assert.equal(await page.$(refresh), null, "provider step has no Refresh");
		await tap(page, id("model-provider-groq"));
		await expectPhoneStep(page, "models");
		await page.waitForSelector(`${sheet} ${refresh}`, { visible: true });
		await tap(page, backToProviders);
		await expectPhoneStep(page, "providers");
		assert.equal(await page.$(refresh), null, "returning to providers hides Refresh");
		await tabTo(page, sheet, antigravity);
		await page.keyboard.press("Enter");
		await expectPhoneStep(page, "models");
		await expectPressed(page, shared, false);
		assert.match(await page.$eval(shared, button => button.textContent), /Antigravity Gemini Shared/);
		await page.keyboard.press("Tab");
		await page.waitForSelector(`${search}:focus`, { visible: true });
		await page.keyboard.type("flash");
		assert.deepEqual(await visibleOptions(page, "model-option-"), ["acp-flash"]);
		assert.ok(await tabTo(page, sheet, search) > 1, "Tab visits other controls before returning to search");
		await tap(page, backToProviders);
		await expectPhoneStep(page, "providers");
		await expectPressed(page, id("model-provider-google"));

		await tap(page, antigravity);
		await page.keyboard.press("Tab");
		await page.waitForSelector(`${search}:focus`);
		await page.keyboard.type("shared");
		await expectSave(page, () => page.keyboard.press("Enter"), { model: antigravityModel, thinkingLevel: "low" });
		await expectPhoneStep(page, "thinking");
		assert.deepEqual((await visibleOptions(page, "thinking-option-")).sort(), ["high", "low"]);
		const saved: ChatSettings = { model: antigravityModel, thinkingLevel: "high" };
		await page.keyboard.press("Tab");
		await page.waitForSelector(`${id("thinking-option-low")}:focus`);
		await page.keyboard.press("Tab");
		await page.waitForSelector(`${id("thinking-option-high")}:focus`);
		await expectSave(page, () => page.keyboard.press("Enter"), saved);
		await expectPressed(page, id("thinking-option-high"));
		await page.waitForSelector(`${id("thinking-option-high")}:enabled`);
		await tabTo(page, sheet, backToModels);
		await page.keyboard.press("Enter");
		await expectPhoneStep(page, "models");
		await expectPressed(page, shared);
		await tap(page, backToProviders);
		await expectPhoneStep(page, "providers");
		await expectPressed(page, antigravity);

		await page.reload();
		await expectClosedSelection(page, saved);
		await reloadFromServer(page, saved);
		await tap(page, trigger);
		await expectPhoneStep(page, "providers");
		await expectPressed(page, antigravity);
		await tap(page, antigravity);
		await expectPhoneStep(page, "models");
		await expectPressed(page, shared);
		await page.keyboard.press("Escape");
		await page.waitForSelector(`${trigger}[aria-expanded="false"]`, { visible: true });
	});

	for (const [layout, viewport] of [["desktop", wide], ["phone", phone]] as const) {
		it(`${layout} saves a ChatGPT speed override, drops it on Gemini and follows all Strong preferences after reload`, async t => {
			const pinned: ChatSettings = { model: strong.model, thinkingLevel: "low", speed: "standard" };
			const page = await openPage(t, viewport, pinned);
			const activate = (button: string) => layout === "phone" ? tap(page, button) : page.locator(button).click();
			const speedPrefix = layout === "phone" ? "mobile-speed-option-" : "session-speed-";
			const panel = layout === "phone" ? sheet : desktopMenu;
			const openSpeeds = async () => { if (layout === "phone") await activate(id("mobile-option-speed")); };
			await activate(trigger);
			await openSpeeds();
			await expectPressed(page, id(speedPrefix + "standard"));
			assert.deepEqual((await visibleOptions(page, speedPrefix)).sort(), ["fast", "standard", "ultrafast"]);
			const fast: ChatSettings = { ...pinned, speed: "fast" };
			await tabTo(page, panel, id(speedPrefix + "fast"));
			await expectSave(page, () => page.keyboard.press("Enter"), fast);
			await page.waitForSelector(`${id("model-provider-chatgpt")}:enabled`);
			await tabTo(page, panel, id("model-provider-antigravity"));
			await reloadFromServer(page, fast);
			await activate(trigger);
			await openSpeeds();
			await expectPressed(page, id(speedPrefix + "fast"));

			await activate(id("model-provider-antigravity"));
			await expectSave(page, () => activate(shared), { model: antigravityModel, thinkingLevel: "low" });
			await expectPressed(page, id("thinking-option-low"));
			assert.deepEqual(await visibleOptions(page, speedPrefix), []);
			if (layout === "phone") {
				assert.equal(await page.$(id("mobile-option-speed")), null);
				await activate('button[aria-label="Back to models"]');
				await activate('button[aria-label="Back to providers"]');
			}
			const inherit = id("model-inherit");
			assert.match(await page.$eval(inherit, button => button.textContent), /Use Strong/);
			await expectSave(page, () => activate(inherit), {});
			await expectPressed(page, inherit);
			await page.waitForSelector(`${id("model-provider-chatgpt")}:enabled`);
			await tabTo(page, panel, id("model-provider-chatgpt"));
			await reloadFromServer(page, {});
			await activate(trigger);
			await expectPressed(page, inherit);
			await expectPressed(page, id("model-provider-chatgpt"));
			await openSpeeds();
			await expectPressed(page, id(speedPrefix + "ultrafast"));
		});
	}
});
