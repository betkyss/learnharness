import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const target = "switch-plan";
const title = "Long lesson title that must truncate at the same character while the destination loads";
const snapshotIds = ["a", "b", "c", "d", "e"].map(id => id.repeat(64));

export function seedChatSwitching(dataDir, checkId) {
	const chats = path.join(dataDir, "chats");
	const lesson = JSON.parse(fs.readFileSync(path.join(chats, checkId + ".json"), "utf8"));
	const image = { mimeType: "image/png", width: 1, height: 1, data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/q18AAAAASUVORK5CYII=" };
	const figures = snapshotIds.map((snapshotId, i) => ({
		path: `/fixture/${i}.png`, caption: `Fixture pixel ${i}`, snapshotId, width: 1, height: 1, mimeType: image.mimeType,
	}));
	lesson.messages.unshift(
		{ ...lesson.messages[0], id: "pictures", content: figures.map((details, i) => ({ type: "toolCall", id: `picture-${i}`, name: "show_image", arguments: { path: details.path } })) },
		...figures.map((details, i) => ({ ...lesson.messages[1], id: `result-${i}`, toolCallId: `picture-${i}`, toolName: "show_image", details })),
		{ role: "user", id: "next", content: "Continue the lesson", timestamp: 2 },
	);
	fs.writeFileSync(path.join(chats, target + ".json"), JSON.stringify({
		...lesson, id: target, title, tree: { nodes: [{ id: "a", title: "First step" }], edges: [], version: 1 },
		imageSnapshots: Object.fromEntries(snapshotIds.map(id => [id, image])),
	}));
	fs.writeFileSync(path.join(dataDir, "plugins-state.json"), JSON.stringify({ version: 1, enabled: { "drawing-pad": true } }));
}

// On a fresh desktop page the sidebar opens to the width of its inner rail.
export async function waitForDesktopSidebar(page) {
	await page.waitForFunction(() => {
		const sidebar = document.querySelector("[data-session-sidebar]");
		return sidebar && !sidebar.inert && sidebar.clientWidth === sidebar.firstElementChild.offsetWidth;
	});
}

// Hold only the destination RSC response. The real sidebar, routing, action
// placement, snapshot endpoint and dock all run against the disposable server.
export async function checkChatSwitching(browser, origin, from, width) {
	const context = await browser.createBrowserContext();
	try {
		const page = await context.newPage();
		await page.setViewport({ width, height: 844, isMobile: width < 768, hasTouch: width < 768 });
		await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
		const errors = [];
		page.on("pageerror", error => errors.push(error.message));
		let gate, imageRequests = 0;
		await page.setRequestInterception(true);
		page.on("request", async request => {
			const url = new URL(request.url());
			if (/^https?:$/.test(url.protocol) && (url.origin !== origin || (request.method() === "POST" && /^\/api\/chat(?:\/|$)/.test(url.pathname)))) {
				await request.abort();
				return;
			}
			if (url.pathname.startsWith(`/api/chats/${target}/images/`)) {
				imageRequests++;
				await new Promise(resolve => setTimeout(resolve, 250));
			}
			if (url.pathname === "/chat/" + target && request.headers().rsc) await gate;
			if (!request.isInterceptResolutionHandled()) await request.continue().catch(() => {});
		});
		await page.goto(origin + "/chat/" + from, { waitUntil: "domcontentloaded" });
		await page.waitForSelector('[data-testid="dock-spacer"]');
		await page.waitForSelector(`[data-session-id="${target}"]`);
		if (width >= 928) await waitForDesktopSidebar(page);
		const open = async (id, refresh = false) => {
			const freshTail = refresh && page.waitForResponse(res => res.url().startsWith(`${origin}/api/chats/${target}?tail=`) && res.ok());
			if (width < 928 && !await page.$('[data-session-sidebar][role="dialog"]:not([inert])')) {
				await page.click('header [aria-label="Open sidebar"]');
				await page.waitForFunction(() => document.querySelector("[data-session-sidebar]").getBoundingClientRect().left >= -1);
			}
			await page.waitForSelector(`[data-session-id="${id}"]`);
			if (refresh) {
				await page.hover(`[data-session-id="${id}"]`);
				await freshTail;
				await page.waitForFunction(id => {
					const entry = JSON.parse(sessionStorage.getItem("lh:swr:v1:chat:tail:" + id) ?? "null");
					return entry && Date.now() - entry.updatedAt < 25000;
				}, {}, id);
			}
			await page.click(`[data-session-id="${id}"]`);
		};
		const metrics = (paragraphIndex) => page.evaluate(paragraphIndex => {
			const surface = document.querySelector("[data-session-surface]");
			const rect = node => ["x", "y", "width", "height"].map(k => Math.round(node.getBoundingClientRect()[k]));
			const paragraphs = [...surface.querySelectorAll(".lh-prose p")];
			const viewportTop = surface.querySelector("header").getBoundingClientRect().bottom;
			const index = paragraphIndex ?? paragraphs.findIndex(p => p.getBoundingClientRect().top > viewportTop + 20);
			return {
				paragraphIndex: index, paragraphTop: paragraphs[index]?.getBoundingClientRect().top,
				title: rect(surface.querySelector("header [data-plugin-chrome-title]")),
				plan: rect(surface.querySelector("header [data-testid=plan-chip]")),
				phase: rect(surface.querySelector("header [data-testid=phase-chip]")),
				actions: rect(surface.querySelector("header [data-testid=plugin-top-bar-actions]")),
				images: surface.querySelectorAll('[data-testid="image-card"] img').length,
			};
		}, paragraphIndex);
		const visits = [];
		for (const warm of [false, true]) {
			let release;
			gate = new Promise(resolve => { release = resolve; });
			try {
				if (warm) await page.evaluate(() => {
					navigator.connection.saveData = false;
					const now = Date.now.bind(Date);
					Date.now = () => now() + 26000;
				});
				await open(target, warm);
				await page.waitForSelector('[data-testid="chat-route-loading"] header [data-testid="plugin-top-bar-actions"] button:disabled');
				if (warm) {
					await page.waitForFunction(n => document.querySelectorAll('[data-testid="chat-route-loading"] [data-testid="image-card"] img').length === n, {}, snapshotIds.length);
					await page.evaluate(count => {
						window.missingSwitchImage = false;
						new MutationObserver(() => {
							const surface = document.querySelector("[data-session-surface]");
							if (surface?.querySelectorAll('[data-testid="image-card"] img').length !== count) window.missingSwitchImage = true;
						}).observe(document.body, { childList: true, subtree: true });
					}, snapshotIds.length);
				}
				visits.push({ warm, pending: await metrics(), imageRequestsAtPreview: imageRequests });
			} finally { release(); }
			await page.waitForSelector('[data-testid="chat-route-loading"]', { hidden: true });
			await page.waitForFunction(n => document.querySelectorAll('[data-testid="image-card"] img').length === n, {}, snapshotIds.length);
			await page.waitForSelector('[data-testid="coverage-ring"]');
			await page.waitForSelector('[data-testid="teach-check-reveal"]');
			await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
			const visit = visits.at(-1);
			const ready = await metrics(warm ? visit.pending.paragraphIndex : undefined);
			visit.ready = ready;
			for (const field of ["title", "plan", "phase", "actions"]) assert.deepEqual(visit.pending[field], ready[field], `${width}px ${field} moved`);
			if (warm) {
				assert.ok(visit.pending.paragraphTop > 0 && visit.pending.paragraphTop < 844);
				assert.ok(Math.abs(visit.pending.paragraphTop - ready.paragraphTop) <= 1, "cached Check used its expanded height");
				assert.equal(await page.evaluate(() => window.missingSwitchImage), false, "image disappeared during handoff");
				assert.equal(visit.pending.images, snapshotIds.length);
				assert.equal(ready.images, snapshotIds.length);
				assert.equal(imageRequests, visit.imageRequestsAtPreview, "cached and live rows must share the destination image");
			} else {
				const reserve = await page.$eval('[data-testid="dock-spacer"]', el => el.offsetHeight);
				const edit = '[data-testid="reading-thinking-field"] [contenteditable=true]';
				const natural = await page.$eval(".lh-dock-block", el => el.offsetHeight);
				await page.focus(edit);
				await page.keyboard.sendCharacter("Reading a longer line. ".repeat(70));
				await page.waitForFunction((old, spacer) => document.querySelector(".lh-dock-block").offsetHeight > old + 20
					&& document.querySelector('[data-testid="dock-spacer"]').offsetHeight > spacer + 20, {}, natural, reserve);
				await page.$eval(edit, el => {
					const range = document.createRange();
					range.selectNodeContents(el);
					const selection = getSelection();
					selection.removeAllRanges();
					selection.addRange(range);
				});
				await page.keyboard.press("Backspace");
				await page.waitForFunction(old => Math.abs(document.querySelector(".lh-dock-block").offsetHeight - old) <= 1, {}, natural);
				assert.ok(await page.$eval('[data-testid="dock-spacer"]', (el, old) => el.offsetHeight > old + 20, reserve), "the live dock should retain the taller reading position");
				await page.click('[data-testid="teach-check-reveal"]');
				await page.waitForFunction(old => document.querySelector('[data-testid="dock-spacer"]').offsetHeight > old + 20, {}, reserve);
				await open(from);
				await page.waitForFunction(id => location.pathname.endsWith("/" + id) && !document.querySelector('[data-testid="chat-route-loading"]'), {}, from);
			}
		}
		assert.deepEqual(errors, []);
		return visits;
	} finally { await context.close(); }
}
