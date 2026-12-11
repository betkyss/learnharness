/** Playwright regression against a local Next server on port 3171. See --seed below.
 * PLAYWRIGHT_MODULE can point to an existing Playwright installation; proof
 * screenshots are optional (LH_DOCK_SCROLL_PROOF_DIR). No server is started here.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const origin = "http://localhost:3171";
const prediction = "scroll-end-proof";
const teachCheck = "scroll-end-check";
const assistant = (id, content) => ({ id, role: "assistant", content, stopReason: "toolUse", timestamp: 2 });

if (process.argv[2] === "--seed") {
	const dataDir = process.argv[3];
	assert.ok(dataDir, "Pass an isolated data directory with --seed <dir>, then start Next with LH_DATA_DIR=<dir>");
	const chats = join(dataDir, "chats");
	mkdirSync(chats, { recursive: true });
	const text = Array.from({ length: 18 }, (_, i) =>
		`**Example ${i + 1}.** Try recalling an idea after a break before rereading it. An effortful but successful recall gives you information about what you did and did not retain.`,
	).join("\n\n");
	for (const [id, type] of [[prediction, "predict"], [teachCheck, "check"]]) {
		const messages = [{ id: "user-1", role: "user", content: "Help me understand spaced practice.", timestamp: 1 }];
		if (type === "check") {
			messages.push(assistant("probe", [{ type: "toolCall", id: "probe", name: "probe_done", arguments: {} }]));
			messages.push({ id: "probe-result", role: "toolResult", toolCallId: "probe", toolName: "probe_done", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 2 });
		}
		messages.push(assistant("teacher-1", [{ type: "text", text }, {
			type: "toolCall", id: "quiz-scroll", name: "quiz", arguments: {
				type, ...(type === "check" ? { nodeId: "spacing" } : {}),
				question: "Which review schedule usually supports longer retention?",
				options: [["Three sessions on one evening", "mass"], ["Three sessions spread over a week", "spaced"], ["Three rereads without testing recall", "reread"], ["One very long review", "single"]].map(([label, value]) => ({ label, value })),
				correctAnswer: "spaced", explanation: "Spacing makes later recall more effortful.",
			},
		}]));
		const stamp = new Date(1).toISOString();
		writeFileSync(join(chats, `${id}.json`), JSON.stringify({ id, title: "Spaced practice · answer dock", messages, createdAt: stamp, updatedAt: stamp }));
	}
	process.exit(0);
}

const require = createRequire(import.meta.url);
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ executablePath: process.env.LH_TEST_CHROME });
const proofDir = process.env.LH_DOCK_SCROLL_PROOF_DIR;
if (proofDir) mkdirSync(proofDir, { recursive: true });
const errors = [];
const viewport = { width: 1280, height: 850 };
const barSelector = '[data-testid="question-dock-bar"]';
const dockSelector = '[data-testid="question-dock"]';
const revealSelector = '[data-testid="teach-check-reveal"]';
const scrollerSelector = "[data-answer-dock-scroll-test]";
const spacerSelector = '[data-testid="dock-spacer"]';
const draft = "Leave time between retrieval attempts.";

async function open(page, id = prediction) {
	page.on("pageerror", error => errors.push(error.message));
	// No provider requests or outside assets needed for this fixture.
	await page.route("**/*", route => {
		const url = new URL(route.request().url());
		if (url.origin !== origin) return route.abort();
		if (url.pathname === "/api/events") return route.fulfill({ status: 204 });
		if (route.request().method() === "POST") {
			errors.push(`Unexpected POST ${url.pathname}`);
			return route.abort();
		}
		return route.continue();
	});
	await page.goto(`${origin}/chat/${id}`);
	await page.locator('[data-chat-ready="true"]').waitFor({ timeout: 20000 });
	const spacer = page.locator(spacerSelector);
	await spacer.evaluate(el => {
		let scrolling = el.parentElement;
		while (scrolling && getComputedStyle(scrolling).overflowY !== "auto") scrolling = scrolling.parentElement;
		if (!scrolling) throw new Error("Transcript scroller not found");
		scrolling.dataset.answerDockScrollTest = "";
		scrolling.tabIndex = -1;
	});
	const scroller = page.locator(scrollerSelector);
	const box = await scroller.boundingBox();
	assert.ok(box);
	await page.mouse.move(box.x + box.width / 2, box.y + 55);
	await page.locator(id === teachCheck ? revealSelector : dockSelector).waitFor();
	await atBottom(page);
	await page.waitForTimeout(450); // let initial viewport/growth guards settle
	return { bar: page.locator(barSelector), dock: page.locator(dockSelector) };
}

async function read(page) {
	return page.evaluate(() => {
		const el = document.querySelector("[data-answer-dock-scroll-test]");
		const height = document.querySelector('[data-testid="dock-spacer"]').offsetHeight;
		const max = el.scrollHeight - el.clientHeight;
		return { top: el.scrollTop, gap: max - el.scrollTop, max, height };
	});
}

async function atBottom(page) {
	await page.waitForFunction(() => {
		const el = document.querySelector("[data-answer-dock-scroll-test]");
		return el && el.scrollHeight - el.clientHeight - el.scrollTop <= 2;
	}, undefined, { timeout: 5000 });
}

async function watch(page) {
	await page.evaluate(({ barSelector, spacerSelector }) => {
		window.dockScrollWatch?.observer.disconnect();
		const el = document.querySelector("[data-answer-dock-scroll-test]");
		const spacer = document.querySelector(spacerSelector);
		let wasFolded = !!document.querySelector(barSelector);
		const states = [];
		const observer = new MutationObserver(() => {
			const folded = !!document.querySelector(barSelector);
			if (folded === wasFolded) return;
			states.push({ folded, gap: el.scrollHeight - el.clientHeight - el.scrollTop, height: spacer.offsetHeight });
			wasFolded = folded;
		});
		observer.observe(document.body, { childList: true, subtree: true });
		window.dockScrollWatch = { observer, states };
	}, { barSelector, spacerSelector });
	return () => page.evaluate(() => window.dockScrollWatch.states);
}

async function key(page, name) {
	await page.locator(scrollerSelector).evaluate(el => el.focus({ preventScroll: true }));
	await page.keyboard.press(name);
}

async function wheel(page, dy, count) {
	for (let i = 0; i < count; i++) {
		await page.mouse.wheel(0, dy);
		await page.waitForTimeout(50);
	}
}

async function shot(page, name) {
	if (proofDir) await page.screenshot({ path: join(proofDir, `${name}.png`), scale: "css", style: "nextjs-portal { display: none !important }" });
}

try {
	const page = await browser.newPage({ viewport });
	page.setDefaultTimeout(5000);
	const { bar, dock } = await open(page);
	const editor = dock.getByTestId("thinking-field").locator("[contenteditable=true]");
	await editor.fill(draft);
	await wheel(page, -28, 6);
	assert.ok((await read(page)).gap > 96 && await dock.isVisible(), "scroll must not fold a focused editor");
	assert.equal(await editor.textContent(), draft);
	await editor.blur();
	await key(page, "End");
	await atBottom(page);
	await dock.getByRole("radio", { name: /Three sessions spread over a week/ }).click();
	await page.locator(":focus").blur();
	await shot(page, "after-open");

	const initial = await read(page);
	const transitions = await watch(page);
	await wheel(page, -8, 10);
	assert.ok((await read(page)).gap <= 96 && await dock.isVisible(), "peek within 96 px stays open");
	await wheel(page, -8, 6);
	await page.waitForTimeout(250); // finish the 120 ms height morph
	const folded = await read(page);
	const foldTransitions = await transitions();
	assert.deepEqual(foldTransitions.map(x => x.folded), [true], `fold once (${JSON.stringify(foldTransitions)})`);
	assert.ok(await bar.isVisible() && folded.gap > 96, JSON.stringify(folded));
	assert.equal(folded.max, initial.max, "the fold must not move the scroll end");
	assert.equal(folded.height, initial.height, "the visual morph must retain the spacer");
	await shot(page, "after-fold");
	await wheel(page, 8, 20);
	await atBottom(page);
	assert.deepEqual((await transitions()).map(x => x.folded), [true, false]);
	assert.equal(await editor.textContent(), draft);
	assert.equal(await dock.getByRole("radio", { name: /Three sessions spread over a week/ }).getAttribute("aria-checked"), "true");
	await shot(page, "after-return");
	console.log("Slow wheel: one fold, stable geometry and retained draft on return", { initial, folded, transitions: await transitions() });

	await key(page, "PageUp");
	await bar.waitFor();
	const clickTransitions = await watch(page);
	await bar.click();
	await dock.waitFor();
	await atBottom(page);
	assert.deepEqual((await clickTransitions()).map(x => x.folded), [false], "bar click stays open throughout reveal scroll");
	await shot(page, "after-bar-click");
	await dock.getByRole("button", { name: "Collapse question" }).click();
	await bar.waitFor();
	await key(page, "PageUp");
	await page.waitForTimeout(250);
	await key(page, "End");
	await atBottom(page);
	assert.ok(await bar.isVisible(), "End must not undo manual collapse");
	await bar.click();
	await dock.waitFor();
	console.log("Keyboard fold, explicit bar reveal and manual collapse passed");
	await page.close();

	const resized = await browser.newPage({ viewport: { ...viewport, height: 680 } });
	resized.setDefaultTimeout(5000);
	const resizeDock = await open(resized);
	await wheel(resized, -8, 16);
	await resizeDock.bar.waitFor();
	const resizeTransitions = await watch(resized);
	await resized.setViewportSize({ ...viewport, height: 900 });
	await atBottom(resized); // viewport growth clamps the transcript to the new end
	await resized.waitForTimeout(450);
	assert.deepEqual(await resizeTransitions(), [], "viewport clamp is not return intent");
	await shot(resized, "after-viewport-clamp");
	await wheel(resized, -12, 4); // make room to deliberately return after the clamp
	await key(resized, "End");
	await resizeDock.dock.waitFor();
	assert.deepEqual((await resizeTransitions()).map(x => x.folded), [false]);
	console.log("Viewport clamp stayed folded; keyboard End reopened on deliberate return");
	await resized.close();

	const check = await browser.newPage({ viewport });
	check.setDefaultTimeout(5000);
	const checkDock = await open(check, teachCheck);
	await key(check, "PageUp");
	await check.waitForTimeout(250);
	await key(check, "End");
	await atBottom(check);
	assert.ok(await check.locator(revealSelector).isVisible(), "reaching bottom must not reveal a teach check");
	await check.locator(revealSelector).click();
	await checkDock.dock.waitFor();
	await atBottom(check);
	assert.ok(await checkDock.dock.isVisible());
	console.log("Teach check reveal protection passed");
	await check.close();

	const mobile = await browser.newPage({ ...devices["iPhone 13"] });
	mobile.setDefaultTimeout(5000);
	const touchDock = await open(mobile);
	const cdp = await mobile.context().newCDPSession(mobile);
	async function swipe(y, distance) {
		const touchPoints = y => [{ x: 200, y }];
		await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touchPoints(y) });
		for (let i = 1; i <= 20; i++) {
			await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touchPoints(y + distance * i / 20) });
			await mobile.waitForTimeout(20);
		}
		await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	}
	const touchTransitions = await watch(mobile);
	await swipe(100, 185);
	await touchDock.bar.waitFor();
	console.log("Mobile after fold", await read(mobile));
	await swipe(480, -400);
	console.log("Mobile after return", await read(mobile), await touchTransitions());
	await touchDock.dock.waitFor();
	assert.deepEqual((await touchTransitions()).map(x => x.folded), [true, false]);
	console.log("Mobile touch scroll folded and reopened once each");
	assert.deepEqual(errors, [], "no page errors or POST requests");
} finally {
	await browser.close();
}
