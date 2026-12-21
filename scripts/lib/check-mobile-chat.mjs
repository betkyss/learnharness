import { sideChatOpen, sideChatPanel } from "./tool-tab-selectors.mjs";
import assert from "node:assert/strict";

export const inlineMarkdownSample = [
	"Обычная строка над примером.",
	"При запуске `/feature` он следует инструкции из `feature.md`: ищет в проекте код, относящийся к задаче",
	"Обычная строка под примером.",
].join("\n");

export const wrappingCodeSource = [
	"# Feature Planning",
	"",
	`Create a plan in specs/*.md and complete the validation with ${"a".repeat(130)}.`,
	"  Keep this required command.",
].join("\n");

export const wrappingMarkdownSample = [
	`Read (\`IMPORTANT: Keep the required command ${"b".repeat(130)}\`), then run it.`,
	"```md startLine=7\n" + wrappingCodeSource + "\n```",
].join("\n\n");

export function measureCodeWrapping(scope) {
	const inline = [...scope.querySelectorAll('p [data-streamdown="inline-code"]')]
		.find(el => el.textContent.startsWith("IMPORTANT: Keep the required command "));
	const block = [...scope.querySelectorAll('[data-testid="md-code"]')]
		.find(el => el.querySelector("pre")?.textContent.includes("# Feature Planning"));
	const body = block.querySelector('[data-streamdown="code-block-body"]');
	const code = body.querySelector("pre > code");
	const range = document.createRange();
	const rects = el => {
		range.selectNodeContents(el);
		return [...range.getClientRects()].filter(rect => rect.width > 0);
	};
	const rows = boxes => new Set(boxes.map(rect => Math.round(rect.top))).size;
	const inlineRects = rects(inline);
	const paragraph = inline.closest("p").getBoundingClientRect();
	const well = body.getBoundingClientRect();
	return {
		inlineRows: rows(inlineRects),
		inlineFits: inlineRects.every(rect => rect.left >= paragraph.left - 1 && rect.right <= paragraph.right + 1),
		blockFits: body.scrollWidth <= body.clientWidth + 1 && rects(code).every(rect => rect.left >= well.left - 1 && rect.right <= well.right + 1),
		startLine: getComputedStyle(code).counterReset,
		lines: [...code.children].map(line => ({
			text: line.textContent.trimEnd(),
			rows: rows(rects(line)),
			counted: getComputedStyle(line, "::before").counterIncrement === "line 1",
		})),
	};
}

export function assertCodeWrapping(actual, narrow, label) {
	assert.equal(actual.inlineRows > 1, narrow, `${label} inline code rows`);
	assert.equal(actual.inlineFits, narrow, `${label} inline code fits`);
	assert.equal(actual.blockFits, narrow, `${label} code block fits`);
	assert.equal(actual.startLine, "line 6", `${label} starts at line 7`);
	assert.deepEqual(actual.lines.map(line => line.text), wrappingCodeSource.split("\n"), `${label} retains the source lines`);
	assert.ok(actual.lines.every(line => line.counted), `${label} counts each source line once`);
	assert.equal(actual.lines[2].rows > 1, narrow, `${label} wraps one source line onto several visual rows`);
}

export async function copyWrappedCode(scope) {
	const button = [...scope.querySelectorAll('[aria-label="Copy code"]')]
		.find(el => el.closest('[data-testid="md-code"]').querySelector("pre")?.textContent.includes("# Feature Planning"));
	const clipboard = navigator.clipboard;
	const method = Object.getOwnPropertyDescriptor(clipboard, "writeText");
	let write;
	let timer;
	const copied = new Promise(resolve => {
		write = resolve;
		timer = setTimeout(() => resolve(undefined), 2000);
	});
	Object.defineProperty(clipboard, "writeText", { configurable: true, value: async text => write(text) });
	try {
		button.click();
		return await copied;
	} finally {
		clearTimeout(timer);
		if (method) Object.defineProperty(clipboard, "writeText", method);
		else delete clipboard.writeText;
	}
}

export function measureInlineMarkdown(paragraph) {
	const range = document.createRange();
	const center = box => box.top + box.height / 2;
	const words = [];
	const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
	while (walker.nextNode()) {
		const node = walker.currentNode;
		if (node.parentElement.closest("code")) continue;
		for (const match of node.data.matchAll(/\p{L}+/gu)) {
			range.setStart(node, match.index);
			range.setEnd(node, match.index + match[0].length);
			words.push(range.getBoundingClientRect());
		}
	}
	const style = getComputedStyle(paragraph);
	const leading = parseFloat(style.lineHeight);
	const textRows = new Set(words.map(box => Math.round(center(box) * 10) / 10));
	const code = [...paragraph.querySelectorAll("code")].map(el => {
		range.selectNodeContents(el);
		const glyphs = range.getBoundingClientRect();
		const y = center(glyphs);
		const sameLine = words.filter(box => Math.abs(center(box) - y) < leading / 2);
		const neighbor = sameLine.sort((a, b) => Math.abs(a.x - glyphs.x) - Math.abs(b.x - glyphs.x))[0];
		const punctuation = el.nextSibling;
		let colonOffset = null;
		if (punctuation?.textContent.startsWith(":")) {
			range.setStart(punctuation, 0);
			range.setEnd(punctuation, 1);
			colonOffset = center(range.getBoundingClientRect()) - y;
		}
		return { text: el.textContent, offset: neighbor ? y - center(neighbor) : null, colonOffset };
	});
	return { leading, rows: textRows.size, height: paragraph.getBoundingClientRect().height, code };
}

export function assertInlineMarkdown(actual, reference, label) {
	assert.deepEqual(actual.code.map(item => item.text), ["/feature", "feature.md"], label);
	assert.ok(Math.abs(actual.height - actual.rows * actual.leading) <= 1, `${label} line height: ${JSON.stringify(actual)}`);
	for (const [i, item] of actual.code.entries()) {
		const expected = reference.code[i].offset;
		assert.ok(item.offset !== null && expected !== null && Math.abs(item.offset - expected) <= 1,
			`${label} ${item.text} glyph center: ${item.offset}px, transcript: ${expected}px`);
	}
	const { colonOffset } = actual.code[1];
	assert.ok(colonOffset !== null && Math.abs(colonOffset) < actual.leading / 2, `${label} keeps the colon on the filename's line`);
}

export function mockSideReply(answer, followUpAnswer) {
	const fetchOriginal = window.fetch;
	let saved;
	window.fetch = async (url, options) => {
		if (options?.method !== "POST" || !new URL(url, location.href).pathname.endsWith("/side-chats")) {
			return fetchOriginal(url, options);
		}
		const { anchor, threadId, text } = JSON.parse(options.body);
		const previous = saved?.messages ?? [];
		const thread = { id: threadId ?? "side_" + anchor.messageId, anchor: anchor ?? saved.anchor,
			messages: [...previous, { id: "ask_" + previous.length, role: "user", text }] };
		const reply = saved ? followUpAnswer ?? answer : answer;
		const encode = event => new TextEncoder().encode(JSON.stringify(event) + "\n");
		return new Response(new ReadableStream({
			start(stream) {
				stream.enqueue(encode({ type: "snapshot", thread }));
				stream.enqueue(encode({ type: "text", text: reply }));
				window.finishSideReply = () => {
					const messages = [...thread.messages, { id: "reply_" + previous.length, role: "assistant", text: reply }];
					saved = { ...thread, messages };
					stream.enqueue(encode({ type: "done", thread: saved }));
					stream.close();
				};
			},
		}), { headers: { "Content-Type": "application/x-ndjson" } });
	};
	window.restoreSideReply = () => {
		window.fetch = fetchOriginal;
		delete window.finishSideReply;
		delete window.restoreSideReply;
	};
}

// The caller supplies a mobile page with a long lesson and a pending teach check.
export async function checkMobileChat(page, predictionUrl, screenshot) {
	const side = "[data-session-sidebar]";
	const reveal = '[data-testid="teach-check-reveal"]';
	const hide = '[data-testid="question-dock-collapse"]';

	// Include the pre-click position and each paint through the dock morph and
	// the transcript's resize spring. A final-position check misses a jump back.
	async function transition(button, sidebar = false) {
		return page.evaluate(async (button, sidebar) => {
			const dock = document.querySelector(".lh-dock-block");
			const panel = document.querySelector("[data-session-sidebar]");
			const top = document.querySelector("[role=log]").getBoundingClientRect().top;
			const paragraph = [...document.querySelectorAll("[data-session-find-root] .lh-prose p")].find(el => {
				const rect = el.getBoundingClientRect();
				return rect.top >= top && rect.bottom < dock.getBoundingClientRect().top;
			});
			if (!sidebar && !paragraph) throw new Error("No visible paragraph to track");
			const sample = () => sidebar
				? panel.getBoundingClientRect().left
				: paragraph.getBoundingClientRect().top;
			const frames = [sample()];
			const dockPositions = [dock.getBoundingClientRect().top];
			document.querySelector(button).click();
			const start = performance.now();
			await new Promise(resolve => {
				function next() {
					frames.push(sample());
					dockPositions.push(dock.getBoundingClientRect().top);
					if (performance.now() - start >= 650) resolve();
					else requestAnimationFrame(next);
				}
				requestAnimationFrame(next);
			});
			return { frames, dockPositions };
		}, button, sidebar);
	}
	async function panel(button, opening) {
		const width = await page.$eval(side, el => el.getBoundingClientRect().width);
		const { frames } = await transition(button, true);
		assert.deepEqual([frames[0], frames.at(-1)], opening ? [-width, 0] : [0, -width]);
		assert.ok(frames.some(x => x > Math.min(...frames) + 1 && x < Math.max(...frames) - 1), "sidebar slid between its endpoints");
	}
	await panel('[aria-label="Open sidebar"]', true);
	const gaps = () => page.$eval('[data-testid="activity-section"]', section => {
		const header = section.firstElementChild.getBoundingClientRect();
		const bounds = section.getBoundingClientRect();
		const row = section.querySelector("[data-activity-id] button");
		return [header.top - bounds.top - section.clientTop, (row?.getBoundingClientRect().top ?? bounds.bottom) - header.bottom];
	});
	assert.deepEqual(await gaps(), [8, 8], "idle activity heading");
	await page.setRequestInterception(true);
	const fixture = request => new URL(request.url()).pathname === "/api/activity"
		? request.respond({ contentType: "application/json", body: JSON.stringify({ jobs: [], extractions: [
			{ id: "mobile-row", chatId: "mobile-row", title: "Fixture", phase: "running", startedAt: Date.now() },
		] }) })
		: request.continue();
	page.on("request", fixture);
	try {
		await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
		await page.waitForSelector("[data-activity-id=mobile-row]");
		assert.deepEqual(await gaps(), [8, 8], "activity heading above a row");
	} finally {
		page.off("request", fixture);
		await page.setRequestInterception(false);
	}
	await panel('[aria-label="Close sidebar"]', false);
	assert.equal(await page.$eval(side, el => el.inert && !el.contains(document.elementFromPoint(20, 20))), true);
	await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
	assert.equal(await page.$eval(side, el => parseFloat(getComputedStyle(el).transitionDuration)), 0);
	await page.emulateMediaFeatures([]);

	const scrollBy = distance => page.$eval("[role=log] > div", (el, value) => { el.scrollTop += value; }, distance);
	async function checkFixedReadingPosition(button) {
		const { frames, dockPositions } = await transition(button);
		assert.ok(Math.max(...frames) - Math.min(...frames) <= 1, `paragraph moved during ${button}: ${frames.join(", ")}`);
		assert.ok(Math.max(...dockPositions) - Math.min(...dockPositions) > 10, "dock still moves");
	}
	async function toggleCheck(button) {
		const previousTop = await page.$eval(".lh-dock-block", el => el.getBoundingClientRect().top);
		await page.tap(button);
		await page.waitForFunction(previous => {
			const transcript = document.querySelector("[role=log] > div");
			const dock = document.querySelector(".lh-dock-block").getBoundingClientRect();
			const spacer = document.querySelector('[data-testid="dock-spacer"]').getBoundingClientRect();
			return Math.abs(dock.top - previous) > 10
				&& Math.abs(spacer.height - dock.height - 24) <= 2
				&& transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop <= 2;
		}, { timeout: 5000 }, previousTop);
	}
	await toggleCheck(reveal);
	const optionType = await page.$eval('[data-question-options] [role="radio"] p', paragraph => {
		const code = paragraph.querySelector("code");
		const number = paragraph.querySelector(".lh-inline-number");
		if (!number) throw new Error("Expected an inline numeral in the Check option");
		const range = document.createRange();
		range.selectNodeContents(paragraph.firstChild);
		const text = range.getBoundingClientRect();
		range.selectNodeContents(number);
		const digit = range.getBoundingClientRect();
		return {
			font: getComputedStyle(paragraph).fontSize, codeFont: getComputedStyle(code).fontSize,
			lineHeight: parseFloat(getComputedStyle(paragraph).lineHeight), codeHeight: code.getBoundingClientRect().height,
			centerOffset: Math.abs((digit.top + digit.height / 2) - (text.top + text.height / 2)),
		};
	});
	assert.equal(optionType.codeFont, optionType.font);
	assert.ok(optionType.codeHeight <= optionType.lineHeight, "inline code fits the answer line");
	assert.ok(optionType.centerOffset <= 2, "the number and its answer text share the same line");
	await scrollBy(100000);
	await toggleCheck(hide);
	await scrollBy(-350);
	await toggleCheck('[data-testid="question-dock-bar"]');
	await toggleCheck(hide);
	await toggleCheck('[data-testid="question-dock-bar"]');

	const transcript = "[role=log] > div";
	const option = '[data-testid="question-dock"] [role="radio"]';
	const beforeChoice = await page.$eval(transcript, el => el.scrollTop);
	await page.tap(option);
	await page.waitForSelector(option + '[aria-checked="true"]');
	const afterChoice = await page.$eval(transcript, el => el.scrollTop);
	// Focus stays inside the question while the reader moves above the end.
	await page.$eval(option, el => el.focus({ preventScroll: true }));
	await page.$eval(transcript, el => { el.scrollTop = el.scrollHeight - el.clientHeight - 280; });
	await page.setRequestInterception(true);
	let answerRequest;
	const holdAnswer = request => {
		if (request.method() === "POST" && new URL(request.url()).pathname === "/api/chat") answerRequest = request;
		else return request.continue();
	};
	page.on("request", holdAnswer);
	try {
		await page.tap('[aria-label="Submit answer"]');
		await page.waitForSelector('[data-testid="answered-card"]');
		const distance = await page.$eval(transcript, async el => {
			await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			return el.scrollHeight - el.clientHeight - el.scrollTop;
		});
		assert.ok(answerRequest, "the quiz answer was submitted");
		assert.ok(distance <= 2, `a submitted mobile Check answer leaves ${distance}px below the transcript viewport`);
		assert.ok(Math.abs(afterChoice - beforeChoice) <= 1, "choosing an option keeps the reading position");
	} finally {
		await answerRequest?.abort();
		page.off("request", holdAnswer);
		await page.setRequestInterception(false);
	}

	// Predictions arrive expanded and keep their original mobile reading position.
	await page.goto(predictionUrl, { waitUntil: "domcontentloaded" });
	await page.waitForSelector(hide, { visible: true });
	await page.waitForFunction(() => {
		const el = document.querySelector("[role=log] > div");
		return el && el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 2;
	});
	await checkFixedReadingPosition(hide);
	await scrollBy(-350);
	await checkFixedReadingPosition('[data-testid="question-dock-bar"]');
	await checkFixedReadingPosition(hide);
	return checkMobileSideQuestion(page, screenshot);
}

async function checkMobileSideQuestion(page, screenshot) {
	const input = '[data-testid="side-thread-input"]';
	const draft = "Why does the surface get warmer? ".repeat(60) + "x".repeat(180);
	const answer = inlineMarkdownSample;
	const reference = await page.$eval('[data-session-find-root] .lh-prose p:has(br):has(code)', measureInlineMarkdown);
	await page.evaluate(mockSideReply, answer, wrappingMarkdownSample);
	try {
		const entry = '[data-testid="side-conversation-button"]';
		await page.$eval(entry, button => button.scrollIntoView({ block: "center" }));
		await page.waitForFunction(selector => {
			const button = document.querySelector(selector);
			const rect = button.getBoundingClientRect();
			return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
		}, {}, entry);
		await page.tap(entry);
		await page.waitForSelector(input, { visible: true });
		// Safari shrinks and pans the visual viewport independently of the layout
		// viewport. Send the resize event the keyboard normally produces on iOS.
		await page.evaluate(() => {
			Object.defineProperty(visualViewport, "height", { configurable: true, value: 375 });
			Object.defineProperty(visualViewport, "offsetTop", { configurable: true, value: 20 });
			visualViewport.dispatchEvent(new Event("resize"));
		});
		// The viewport listener publishes the keyboard dimensions on the next animation frame.
		await page.waitForFunction(() => {
			const root = document.documentElement;
			return root.dataset.keyboardOpen === "true" &&
				root.style.getPropertyValue("--vvh") === visualViewport.height + "px" &&
				root.style.getPropertyValue("--vv-top") === visualViewport.offsetTop + "px";
		});
		await page.focus(input);
		await page.keyboard.sendCharacter(draft);
		const geometry = await page.$eval(input, field => {
			const bounds = field.closest('[role="dialog"]').getBoundingClientRect();
			const input = field.getBoundingClientRect();
			return {
				inside: bounds.top >= visualViewport.offsetTop && bounds.bottom <= visualViewport.offsetTop + visualViewport.height,
				fieldFits: input.top >= bounds.top && input.bottom <= bounds.bottom && input.left >= bounds.left && input.right <= bounds.right &&
					field.scrollHeight > field.clientHeight && field.scrollWidth <= field.clientWidth + 1,
				text: field.value,
			};
		});
		assert.ok(geometry.inside, "the side conversation fits above the keyboard");
		assert.ok(geometry.fieldFits, "the draft scrolls inside the side conversation");
		assert.equal(geometry.text, draft);
		await page.tap('[aria-label="Send side question"]');
		const streaming = '[data-testid="side-streaming-answer"] p:has(code)';
		await page.waitForSelector(streaming);
		assertInlineMarkdown(await page.$eval(streaming, measureInlineMarkdown), reference, "streaming mobile Side question");
		await page.evaluate(() => window.finishSideReply());
		await page.waitForSelector('[data-testid="side-helper-message"]');
		const result = await page.$eval('[data-testid="side-helper-message"]', message => {
			const bounds = message.closest("[data-side-scroll]").getBoundingClientRect();
			const rect = message.getBoundingClientRect();
			return { visible: rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1, text: message.textContent };
		});
		assert.equal(result.text, answer.replaceAll("`", ""));
		assert.ok(result.visible, "the complete side answer is visible after a long question");
		assertInlineMarkdown(await page.$eval('[data-testid="side-helper-message"] p', measureInlineMarkdown), reference, "mobile Side question");
		assert.ok(await page.$eval(input, field => field === document.activeElement), "tapping Send keeps the keyboard on the side input");

		await page.focus(input);
		await page.keyboard.sendCharacter("Show the complete command.");
		const send = '[aria-label="Send side question"]:not(:disabled)';
		await page.waitForSelector(send);
		await page.tap(send);
		for (const [scope, label] of [
			['[data-testid="side-streaming-answer"]', "streaming mobile Side question"],
			['[data-testid="side-helper-message"]:has([data-testid="md-code"])', "settled mobile Side question"],
		]) {
			await page.waitForSelector(scope + ' [data-testid="md-code"] pre');
			assertCodeWrapping(await page.$eval(scope, measureCodeWrapping), true, label);
			assert.equal(await page.$eval(scope, copyWrappedCode), wrappingCodeSource + "\n");
			if (scope.includes("side-streaming-answer")) await page.evaluate(() => window.finishSideReply());
		}
	} finally {
		await page.evaluate(() => {
			window.restoreSideReply();
			delete visualViewport.height;
			delete visualViewport.offsetTop;
			visualViewport.dispatchEvent(new Event("resize"));
		});
	}
	await page.setViewport({ width: 1440, height: 900 });
	const tabAnswer = `${sideChatPanel} [data-testid="side-helper-message"] p`;
	// The sheet may have had no desktop layout entry yet. Open explicitly.
	await page.locator(sideChatOpen).click();
	await page.waitForSelector(tabAnswer, { visible: true });
	assertInlineMarkdown(await page.$eval(tabAnswer, measureInlineMarkdown), reference, "Side Chat tab");
	await screenshot?.("inline-code-desktop-panel");
	await page.setViewport({ width: 390, height: 900 });
	return reference;
}
