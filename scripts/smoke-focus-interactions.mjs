/** Real-browser focus regressions on an isolated Next dev instance.
 * Run: LH_PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node scripts/smoke-focus-interactions.mjs
 * With Playwright installed locally, omit LH_PLAYWRIGHT_MODULE. Install its Chromium first.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const modulePath = process.env.LH_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : "playwright");
const scratch = path.join(root, ".data/focus-interactions");
fs.mkdirSync(scratch, { recursive: true });
const home = fs.mkdtempSync(path.join(scratch, "run-"));
const data = path.join(home, "data");
const screenshots = path.join(home, "screenshots");
fs.mkdirSync(path.join(data, "chats"), { recursive: true });
fs.mkdirSync(screenshots);
fs.writeFileSync(path.join(home, "auth.json"), "{}\n");

// Offline fonts, as in smoke-chat-width.mjs. No remote model or real user data.
const require = createRequire(import.meta.url);
const { getFontAxes } = require("next/dist/compiled/@next/font/dist/google/get-font-axes.js");
const { getGoogleFontsUrl } = require("next/dist/compiled/@next/font/dist/google/get-google-fonts-url.js");
const fonts = Object.fromEntries(["JetBrains Mono", "Source Sans 3"].map(family => [
	getGoogleFontsUrl(family, getFontAxes(family, ["variable"], ["normal"]), "swap"),
	`@font-face { font-family: '${family}'; src: local('Arial'); font-weight: 100 900; }`,
]));
fs.writeFileSync(path.join(home, "fonts.cjs"), `module.exports = ${JSON.stringify(fonts)};\n`);
const now = new Date().toISOString();
const lesson = "Vectors describe displacement.\n\nScalars describe magnitude.\n\nCoordinates identify a position.";
const explanation = { id: "explanation", role: "assistant", content: [{ type: "text", text: lesson }],
	api: "openai-completions", provider: "fixture", model: "synthetic", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "stop", timestamp: 1 };
const chat = {
	id: "focus_chat", title: "Focus regression lesson", messages: [explanation], kind: "teach", createdAt: now, updatedAt: now,
	sideChats: [{ id: "side_explanation", anchor: { messageId: "explanation", partId: "explanation-t0", blockIndex: 0, blockText: lesson },
		open: true, createdAt: now, messages: [
			{ id: "old-q", role: "user", text: "What makes a vector different?", at: now },
			{ id: "old-a", role: "assistant", text: "A vector has magnitude and direction.", at: now },
		] }],
};
const check = { ...explanation, id: "check", stopReason: "toolUse", content: [{
	type: "toolCall", id: "quiz-check", name: "quiz", arguments: {
		nodeId: "vectors", type: "check", question: "Which one has direction?", options: [{ label: "Vector", value: "vector" }, { label: "Scalar", value: "scalar" }],
		correctAnswer: "vector", explanation: "A vector has direction and magnitude.",
	},
}] };
const thinkingChat = { ...chat, id: "focus_thinking", title: "Focus regression check", sideChats: [], messages: [
	{ ...explanation, id: "probe-done", stopReason: "toolUse", content: [{ type: "toolCall", id: "probe", name: "probe_done", arguments: {} }] },
	{ id: "probe-result", role: "toolResult", toolCallId: "probe", toolName: "probe_done", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 2 },
	explanation, check,
] };
for (const fixture of [chat, thinkingChat]) {
	fs.writeFileSync(path.join(data, "chats", `${fixture.id}.json`), JSON.stringify(fixture));
}

const listener = net.createServer();
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = listener.address();
await new Promise(resolve => listener.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
	cwd: root, stdio: ["ignore", "pipe", "pipe"],
	env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, NODE_ENV: "development", LH_DATA_DIR: data,
		LH_AUTH_FILE: path.join(home, "auth.json"), LH_IGNORE_ENV_KEYS: "1", NEXT_TELEMETRY_DISABLED: "1",
		NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.join(home, "fonts.cjs") },
});
console.log(`Next PID ${server.pid}; scratch: ${home}`);
let logs = "";
const ready = Promise.withResolvers();
const capture = chunk => {
	logs = (logs + chunk).slice(-20000);
	if (logs.includes("Ready in")) ready.resolve();
};
server.stdout.on("data", capture);
server.stderr.on("data", capture);
server.on("error", ready.reject);
server.on("exit", code => ready.reject(new Error(`Next exited: ${code}`)));
let browser;
const deadline = setTimeout(() => ready.reject(new Error("Next did not start")), 30000);
try {
	await ready.promise;
	browser = await chromium.launch({ executablePath: process.env.LH_TEST_CHROME });
	const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
	page.setDefaultTimeout(8000);
	await page.route("**/*", route => {
		const url = new URL(route.request().url());
		if (url.origin !== origin || route.request().method() === "POST") return route.abort();
		return url.pathname === "/api/events" ? route.fulfill({ status: 204 }) : route.continue();
	});
	await page.addInitScript(() => localStorage.setItem("lh:side-thread-mode", "panel"));
	const [response] = await Promise.all([
		page.waitForResponse(r => r.url().endsWith(`/api/chats/${chat.id}/side-chats`) && r.ok(), { timeout: 90000 }),
		page.goto(`${origin}/chat/${chat.id}`, { waitUntil: "domcontentloaded", timeout: 90000 }),
	]);
	await response.finished();
	const panel = page.getByTestId("side-thread-panel");
	const floating = page.getByTestId("side-thread-popover");
	const sideEditor = page.getByTestId("side-thread-input");
	const composer = page.getByTestId("composer").locator("[data-file-path-input]");
	const comment = page.getByRole("textbox", { name: "Comment on selected text" });
	const popup = page.getByTestId("citation-comment-popover");
	const history = page.getByText("A vector has magnitude and direction.", { exact: true });

	async function focusIs(locator) {
		assert.equal(await locator.evaluate(el => el.ownerDocument.activeElement === el), true, "expected the requested editor to own keyboard focus");
	}
	async function selectWord(word, action) {
		const paragraph = page.locator('[data-source-message-id="explanation"] p').filter({ hasText: new RegExp(`^${word} `) });
		await paragraph.scrollIntoViewIfNeeded();
		const point = await paragraph.evaluate((p, count) => {
			const range = document.createRange();
			range.setStart(p.firstChild, 0);
			range.setEnd(p.firstChild, count);
			const rect = range.getBoundingClientRect();
			return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
		}, word.length);
		await page.mouse.dblclick(point.x, point.y);
		assert.equal(await page.evaluate(() => getSelection().toString().trim()), word);
		if (action === ask && await sideEditor.isVisible()) {
			assert.equal(await sideEditor.evaluate(el => el.ownerDocument.activeElement === el), false, "selecting tutor text leaves the side editor");
		}
		await page.getByRole("button", { name: action }).click();
	}
	const ask = "Ask a side question about this selection";
	const cite = "Cite selection in your input";
	const snap = name => page.screenshot({ path: path.join(screenshots, `${name}.png`), caret: "initial" });
	const passage = word => page.getByRole("button", { name: "Show the quoted tutor text" }).filter({ hasText: word }).waitFor();

	await selectWord("Vectors", ask);
	await panel.waitFor();
	await history.waitFor();
	await focusIs(sideEditor);
	await page.keyboard.type("My draft");
	await selectWord("Scalars", ask);
	await passage("Scalars");
	await focusIs(sideEditor);
	await page.keyboard.type(" stays docked");
	assert.equal(await sideEditor.inputValue(), "My draft stays docked");
	await history.waitFor();
	await snap("01-repeat-ask-docked");

	await page.getByRole("button", { name: "Float side conversation" }).click();
	await floating.waitFor();
	// Move the newly floated window off the tutor paragraphs with the real drag handle.
	const header = await floating.getByTestId("side-thread-header").boundingBox();
	assert.ok(header);
	await page.mouse.move(header.x + 120, header.y + header.height / 2);
	await page.mouse.down();
	await page.mouse.move(1120, 360, { steps: 10 });
	await page.mouse.up();
	await selectWord("Coordinates", ask);
	await passage("Coordinates");
	await focusIs(sideEditor);
	assert.equal(await sideEditor.inputValue(), "My draft stays docked");
	await page.keyboard.press("End"); // Float remounts the textarea; the insertion position is not part of Ask.
	await page.keyboard.type(" and floating");
	assert.equal(await sideEditor.inputValue(), "My draft stays docked and floating");
	await history.waitFor();
	await snap("02-repeat-ask-floating");
	await page.getByRole("button", { name: "Close side conversation" }).click();
	await floating.waitFor({ state: "hidden" });

	// Put the caret in the middle; an end-of-field focus would falsely pass an append-only test.
	await composer.click();
	await page.keyboard.type("Left suffix");
	for (let i = 0; i < "suffix".length; i++) await page.keyboard.press("ArrowLeft");
	await selectWord("Vectors", cite);
	await comment.fill("Keep this definition.");
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await popup.waitFor({ state: "hidden" });
	await focusIs(composer);
	await page.keyboard.type("typed after save ");
	assert.equal(await composer.evaluate(el => el.lastChild.textContent), " typed after save suffix");
	await snap("03-cite-save-then-type");

	await composer.getByRole("button", { name: "Edit citation comment" }).click();
	await comment.waitFor();
	assert.equal(await comment.inputValue(), "Keep this definition.");
	await page.keyboard.press("Enter"); // unchanged save via keyboard
	await popup.waitFor({ state: "hidden" });
	await focusIs(composer);
	await page.keyboard.type("[next] ");
	assert.equal(await composer.evaluate(el => el.lastChild.textContent), " [next] typed after save suffix");

	await selectWord("Scalars", cite);
	await comment.fill("Discard this new citation");
	assert.equal(await composer.getByTestId("citation-chip").count(), 2);
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await popup.waitFor({ state: "hidden" });
	assert.equal(await composer.getByTestId("citation-chip").count(), 1);
	assert.equal(await composer.evaluate(el => el.ownerDocument.activeElement === el), false, "Cancel must not focus the original editor");

	await composer.getByRole("button", { name: "Edit citation comment" }).click();
	await comment.fill("Saved when clicking away");
	const outside = page.getByRole("textbox", { name: "Search sessions" });
	await outside.click();
	await popup.waitFor({ state: "hidden" });
	await focusIs(outside);
	await composer.getByRole("button", { name: "Edit citation comment" }).click();
	assert.equal(await comment.inputValue(), "Saved when clicking away");

	await page.goto(`${origin}/chat/${thinkingChat.id}`, { waitUntil: "domcontentloaded", timeout: 90000 });
	const thinking = page.getByTestId("reading-thinking-field").locator("[data-file-path-input]");
	await thinking.click();
	await page.keyboard.type("My reasoning");
	await selectWord("Scalars", cite);
	await comment.fill("A useful distinction.");
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await popup.waitFor({ state: "hidden" });
	await focusIs(thinking);
	await page.keyboard.type("Continue thinking");
	assert.equal(await thinking.evaluate(el => el.lastChild.textContent), " Continue thinking");
	await snap("04-cite-save-to-reading-thinking");

	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`${origin}/chat/${chat.id}`, { waitUntil: "domcontentloaded", timeout: 90000 });
	const closeSidebar = page.getByRole("button", { name: "Close sidebar", exact: true });
	if (await closeSidebar.isVisible()) await closeSidebar.click();
	await selectWord("Vectors", ask);
	await page.getByTestId("side-thread-sheet-backdrop").waitFor();
	await focusIs(sideEditor);
	await page.keyboard.type("Continue in the mobile sheet");
	assert.equal(await sideEditor.inputValue(), "Continue in the mobile sheet");
	await snap("05-ask-mobile-sheet");
	console.log(`Focus regression passed; screenshots: ${screenshots}`);
} catch (error) {
	console.error(logs);
	throw error;
} finally {
	clearTimeout(deadline);
	try { await browser?.close(); }
	finally {
		if (server.pid && server.exitCode === null && server.signalCode === null) {
			const exited = once(server, "exit");
			process.kill(server.pid, "SIGTERM");
			await exited;
		}
	}
}
