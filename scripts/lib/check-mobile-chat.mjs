import assert from "node:assert/strict";

// The caller supplies a mobile page with a long lesson and a pending teach check.
export async function checkMobileChat(page, predictionUrl) {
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
	async function checkPosition(button) {
		const { frames, dockPositions } = await transition(button);
		assert.ok(Math.max(...frames) - Math.min(...frames) <= 1, `paragraph moved during ${button}: ${frames.join(", ")}`);
		assert.ok(Math.max(...dockPositions) - Math.min(...dockPositions) > 10, "dock still moves");
	}
	await checkPosition(reveal);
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
	await checkPosition(hide);
	await scrollBy(-350);
	await checkPosition('[data-testid="question-dock-bar"]');
	await checkPosition(hide);
	await checkPosition('[data-testid="question-dock-bar"]');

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

	// Predictions arrive expanded. Hide and reopen use the same reading
	// position rule as a teach check without changing the arrival behavior.
	await page.goto(predictionUrl, { waitUntil: "domcontentloaded" });
	await page.waitForSelector(hide, { visible: true });
	await page.waitForFunction(() => {
		const el = document.querySelector("[role=log] > div");
		return el && el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 2;
	});
	await checkPosition(hide);
	await scrollBy(-350);
	await checkPosition('[data-testid="question-dock-bar"]');
	await checkPosition(hide);
	await checkMobileSideQuestion(page);
}

export async function checkMobileSideQuestion(page) {
	const input = '[data-testid="side-thread-input"]';
	const draft = "Why does the surface get warmer? ".repeat(60) + "x".repeat(180);
	const answer = "Absorbed light transfers energy to the surface.";
	await page.setRequestInterception(true);
	const reply = request => {
		if (request.method() !== "POST" || !new URL(request.url()).pathname.endsWith("/side-chats")) return request.continue();
		const { anchor, text } = JSON.parse(request.postData());
		const thread = { id: "side_" + anchor.messageId, anchor, messages: [{ id: "ask", role: "user", text }] };
		const frames = [
			{ type: "snapshot", thread },
			{ type: "text", text: answer },
			{ type: "done", thread: { ...thread, messages: [...thread.messages, { id: "reply", role: "assistant", text: answer }] } },
		];
		return request.respond({ contentType: "application/x-ndjson", body: frames.map(event => JSON.stringify(event)).join("\n") });
	};
	page.on("request", reply);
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
		await page.waitForSelector('[data-testid="side-helper-message"]');
		const result = await page.$eval('[data-testid="side-helper-message"]', message => {
			const bounds = message.closest("[data-side-scroll]").getBoundingClientRect();
			const rect = message.getBoundingClientRect();
			return { visible: rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1, text: message.textContent };
		});
		assert.equal(result.text, answer);
		assert.ok(result.visible, "the complete side answer is visible after a long question");
		assert.ok(await page.$eval(input, field => field === document.activeElement), "tapping Send keeps the keyboard on the side input");
	} finally {
		page.off("request", reply);
		await page.setRequestInterception(false);
		await page.evaluate(() => {
			delete visualViewport.height;
			delete visualViewport.offsetTop;
			visualViewport.dispatchEvent(new Event("resize"));
		});
	}
}
