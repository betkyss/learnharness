/** Playwright + real macOS Electron regression. See docs/desktop-scroll-repro.md. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, ".next/scroll-proof");
const home = path.join(out, "home");
const origin = "http://127.0.0.1:3167";
const id = "scroll_fixture";
const url = `${origin}/chat/${id}`;
const chatFile = path.join(home, `data/chats/${id}.json`);
const prompt = "Продолжай";
const now = Date.now();
const model = { provider: "openai", id: "gpt-4.1-mini", name: "Fixture", contextWindow: 128000, maxTokens: 4096, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
const slots = Object.fromEntries(["strong", "cheap", "vision"].map(slot => [slot, { model: { provider: model.provider, id: model.id } }]));
const messages = Array.from({ length: 8 }, (_, i) => [
	{ id: `user-${i}`, role: "user", content: `Расскажи о примере ${i + 1}`, timestamp: now },
	{ id: `tutor-${i}`, role: "assistant", content: [{ type: "text", text: `### Пример ${i + 1}\n\n` + Array(4).fill("Разберём этот пример подробно. Важно объяснить основную идею и проверить результат на нескольких простых примерах.").join("\n\n") }],
		api: "openai-completions", provider: model.provider, model: model.id, usage: { ...model.cost, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...model.cost, total: 0 } }, stopReason: "stop", timestamp: now },
]).flat();
const record = { id, title: "Desktop scroll fixture", kind: "teach", createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), messages };
function writeRecord(added = []) {
	fs.writeFileSync(`${chatFile}.tmp`, JSON.stringify({ ...record, messages: [...messages, ...added] }));
	fs.renameSync(`${chatFile}.tmp`, chatFile);
}

const [mode = "desktop", tag = "after", trigger = "enter"] = process.argv.slice(2);
if (mode === "--seed") {
	fs.mkdirSync(path.dirname(chatFile), { recursive: true });
	fs.mkdirSync(path.join(home, "tmp"), { recursive: true });
	fs.writeFileSync(path.join(home, "auth.json"), "{}\n");
	fs.writeFileSync(path.join(home, "data/settings.json"), JSON.stringify({ version: 1, models: slots }));
	const require = createRequire(import.meta.url);
	const { getFontAxes } = require("next/dist/compiled/@next/font/dist/google/get-font-axes.js");
	const { getGoogleFontsUrl } = require("next/dist/compiled/@next/font/dist/google/get-google-fonts-url.js");
	const fonts = Object.fromEntries(["JetBrains Mono", "Source Sans 3"].map(family => [
		getGoogleFontsUrl(family, getFontAxes(family, ["variable"], ["normal"]), "swap"),
		`@font-face { font-family: '${family}'; src: local('Arial'); font-weight: 100 900; }`,
	]));
	fs.writeFileSync(path.join(home, "fonts.cjs"), `module.exports = ${JSON.stringify(fonts)};\n`);
	writeRecord();
	console.log(url);
	process.exit();
}
assert.ok(["desktop", "reading", "mobile"].includes(mode));
assert.match(tag, /^[\w-]+$/);
assert.ok(["enter", "click", "long"].includes(trigger));
assert.ok(fs.existsSync(chatFile), "Seed and start the isolated Next server first (see docs)");
writeRecord();
process.env.TMPDIR = `${home}/tmp`;
const { _electron, chromium } = await import(process.env.LH_PLAYWRIGHT_CORE || "playwright-core");
const suffix = `${tag}-${mode}-${trigger}`;
const mobile = mode === "mobile";
const reading = mode === "reading";
const profile = fs.mkdtempSync(path.join(home, "electron-"));
const browser = mobile ? await chromium.launch({ executablePath: process.env.LH_TEST_CHROME }) : await _electron.launch({
	executablePath: `${root}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron`,
	args: [root, `--user-data-dir=${profile}`], cwd: root, timeout: 90000,
	env: { PATH: process.env.PATH, HOME: home, CFFIXED_USER_HOME: home, TMPDIR: process.env.TMPDIR, LH_DATA_DIR: `${home}/data`, LH_DEV_URL: origin },
});
try {
	const context = mobile ? await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }) : browser.context();
	if (!mobile) assert.equal(await browser.evaluate(({ app }) => app.getPath("userData")), `${profile}-dev`);
	await context.tracing.start({ screenshots: true, snapshots: true });
	await context.route("**/*", route => {
		const request = route.request();
		const u = new URL(request.url());
		if (u.origin !== origin || request.method() !== "GET") return route.abort();
		if (u.pathname === "/api/events") return route.fulfill({ status: 204 });
		return route.continue();
	});
	await context.addInitScript(({ id, prompt, model, template, reading }) => {
		const mark = (what, detail) => window.samples?.push({ t: performance.now(), what, detail });
		window.startFrames = () => {
			window.samples = [];
			const spacer = document.querySelector('[data-testid="dock-spacer"]');
			const scroller = spacer.parentElement.parentElement;
			const anchor = document.querySelector(`[data-transcript-row-id="tutor-${reading ? 6 : 7}"]`);
			const geometry = t => ({ t, top: scroller.scrollTop, max: scroller.scrollHeight - scroller.clientHeight,
				y: anchor.getBoundingClientRect().top, spacer: spacer.getBoundingClientRect().height });
			const frame = t => {
				if (!window.samples) return;
				window.samples.push({ what: "frame", ...geometry(t) });
				requestAnimationFrame(frame);
			};
			const observer = new ResizeObserver(() => mark("layout", geometry(performance.now())));
			observer.observe(spacer.parentElement);
			document.addEventListener("keydown", e => { if (e.key === "Enter") mark("send"); }, true);
			document.addEventListener("click", e => { if (e.target.closest('[aria-label="Send"]')) mark("send"); }, true);
			requestAnimationFrame(frame);
		};
		const realFetch = window.fetch.bind(window);
		const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
		let user;
		window.fetch = async (input, init) => {
			const u = new URL(input instanceof Request ? input.url : input, location.href);
			if (u.pathname === "/api/models") return Response.json({ providers: [{ id: model.provider, name: "Fixture", keyPresent: true }], models: [model],
				slots: Object.fromEntries(["strong", "cheap", "vision"].map(slot => [slot, { model }])) });
			if (u.pathname === "/api/chat") {
				const body = JSON.parse(init.body);
				if (body.chatId !== id || body.input.type !== "text" || !body.input.text.endsWith(prompt) || user) throw new Error("Unexpected fixture send");
				mark("post", body.input.text);
				user = { id: "continue-user", role: "user", content: body.input.text, timestamp: Date.now() };
				await wait(120);
				await window.persistFixture([user]);
				mark("ack");
				return Response.json({ ok: true });
			}
			if (u.pathname === `/api/chats/${id}/stream` && user) {
				mark("stream");
				return new Response(new ReadableStream({ async start(controller) {
					const enc = new TextEncoder();
					const event = (type, message) => { mark(type); controller.enqueue(enc.encode(`data: ${JSON.stringify({ type, message })}\n\n`)); };
					await wait(650);
					let answer = { ...template, content: [], timestamp: Date.now() };
					event("message_start", answer);
					await wait(100);
					let text = "";
					for (let i = 0; i < 7; i++) {
						text += (i ? "\n\n" : "") + "Продолжим. Рассмотрим ещё один пример и проверим результат, шаг за шагом. ".repeat(2);
						answer = { ...answer, content: [{ type: "text", text }] };
						event("message_update", answer);
						await wait(90);
					}
					await window.persistFixture([user, { ...answer, id: "continue-answer" }]);
					event("message_end", answer);
					controller.enqueue(enc.encode("data: [DONE]\n\n"));
					controller.close();
				} }), { headers: { "content-type": "text/event-stream" } });
			}
			return realFetch(input, init);
		};
	}, { id, prompt, model, template: { ...messages.at(-1), id: undefined }, reading });

	const page = mobile ? await context.newPage() : await browser.firstWindow();
	await page.exposeBinding("persistFixture", (_, added) => writeRecord(added));
	if (!mobile) await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
	await page.locator('[data-chat-ready="true"]').waitFor();
	if (mobile) {
		const close = page.locator('aside[aria-hidden="false"] [aria-label="Close sidebar"]');
		if (await close.isVisible()) await close.click();
	}
	const editor = page.locator("[data-composer-editor]");
	await editor.fill(trigger === "long" ? `Пожалуйста, поясни подробнее.\n\n${prompt}` : prompt);
	const scroller = page.locator('[data-chat-id] > [role="log"] > div').first();
	const css = await scroller.evaluate(el => [getComputedStyle(el).overflowAnchor, getComputedStyle(el.querySelector("[data-older-transcript-row]")).contentVisibility]);
	await page.waitForTimeout(1000); // don't test the separate initial scroll settle
	if (reading) {
		const box = await scroller.boundingBox();
		await page.mouse.move(box.x + box.width / 2, box.y + 100);
		await page.mouse.wheel(0, -420);
		await page.waitForTimeout(350);
	}
	await page.evaluate(() => window.startFrames());
	await page.waitForTimeout(150);
	if (mobile || trigger === "click") await page.getByRole("button", { name: "Send", exact: true }).click();
	else await editor.press("Enter");
	await page.locator('[data-transcript-row-id="continue-answer"]').waitFor({ state: "attached" });
	await page.waitForTimeout(1000); // allow normal streaming follow animation to finish
	const trace = await page.evaluate(() => { const data = window.samples; window.samples = null; return data; });
	fs.writeFileSync(path.join(out, `${suffix}.json`), JSON.stringify(trace, null, 2));
	await context.tracing.stop({ path: path.join(out, `${suffix}.zip`) });

	const start = trace.find(e => e.what === "send");
	const firstChunk = trace.find(e => e.what === "message_start");
	assert.ok(start && firstChunk && trace.find(e => e.what === "message_end"), "The turn really sent, streamed, and settled");
	const prior = trace.findLast(e => e.what === "frame" && e.t < start.t);
	const frames = trace.filter(e => e.what === "frame" && e.t >= start.t);
	const preChunk = [...frames, ...trace.filter(e => e.what === "layout").map(e => e.detail)].filter(e => e.t >= start.t && e.t < firstChunk.t);
	const max = fn => Math.max(0, ...frames.map(fn));
	const metrics = { css, frames: frames.length, initialGap: prior.max - prior.top,
		reverse: max((f, i) => f.y - (frames[i - 1] ?? prior).y),
		worstFrame: max((f, i) => Math.abs(f.y - (frames[i - 1] ?? prior).y)),
		drift: max(f => Math.abs(f.y - prior.y)), maxGap: max(f => f.max - f.top),
		preChunkGrowth: Math.max(0, ...preChunk.map(f => f.max - prior.max)), finalGap: frames.at(-1).max - frames.at(-1).top };
	console.log(`${suffix} ${JSON.stringify(metrics)}\n${url}\n${path.join(out, suffix)}.{json,zip}`);
	if (process.env.LH_SCROLL_OBSERVE === "1") process.exitCode = 0;
	else if (mobile) assert.deepEqual(css, ["none", "auto"]);
	else if (reading) {
		assert.ok(metrics.initialGap >= 300, "Started scrolled well away from the bottom");
		assert.ok(metrics.drift <= 2 && metrics.finalGap >= 300, "Sending must not move the passage being read");
	} else {
		assert.ok(metrics.initialGap <= 2 && metrics.finalGap <= 2, "Pinned before and after the send");
		assert.ok(metrics.preChunkGrowth <= 160, "The old turn must not inflate before the first reply chunk");
		assert.ok(metrics.reverse <= 2, "An unchanged row must not jump back down the screen while following the reply");
	}
} finally {
	try { await browser.close(); } finally { writeRecord(); }
}
