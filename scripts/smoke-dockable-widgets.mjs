/** Real-font, keyless Chromium smoke against a fresh loopback dev server.
 * First run npm run plugins:setup && npm run plugins:build-core.
 * Set LH_DOCK_SMOKE_PORT to use a specific loopback port. */
import { planTabClose, sideChatClose, sideChatOpen, sideChatPanel, sideChatTab } from "./lib/tool-tab-selectors.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import puppeteer from "puppeteer-core";
import { buildSubagentSteer } from "../src/core/contracts/jobs.ts";
import { boundedSmokeOperation, stopOwnedSmokeServer } from "./lib/owned-smoke-lifetime.mjs";

const root = path.resolve(import.meta.dirname, "..");
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
assert.notEqual(process.platform, "win32", "Run on POSIX to isolate the owned process group");
assert.ok(fs.existsSync(chrome), "Set CHROME_PATH to local Chrome/Chromium");
assert.ok(fs.existsSync(path.join(root, "core-plugins")), "Stage core plugins first");
const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "lh-dock-smoke-"));
const data = path.join(home, "data"), auth = path.join(home, "auth.json");
const id = "dock-smoke";
const plugin = path.join(data, "plugins", id, "dist");
const chat = "chat_dock_smoke", demoChat = "chat_dock_demos", replayChat = "chat_dock_replay";
const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, LH_DATA_DIR: data, LH_AUTH_FILE: auth, LH_IGNORE_ENV_KEYS: "1", NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1" };
let server, browser, logs = "";
try {
	fs.mkdirSync(plugin, { recursive: true });
	fs.mkdirSync(path.join(data, "chats"));
	const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
	json(auth, {});
	json(path.join(data, "plugins-state.json"), { version: 1, communityEnabled: true, enabled: { [id]: true } });
	json(path.join(plugin, "manifest.json"), { apiVersion: 1, id, name: "Dock smoke", version: "0.1.0", minAppVersion: "0.4.1", main: "main.js" });
	fs.writeFileSync(path.join(plugin, "main.js"), `export function activate(ctx) {
  const stats = window.__dockSmoke = { logs: [], opens: {}, entries: [] };
  let captured;
  const action = (id, name, run, location = 'sidebar') => {
    ctx.registerAction({ id, name, run }); ctx.placeAction({ id, actionId: id, location, ...(location === 'top-bar' ? {sessions:['teaching']} : {}) });
  };
  function open(method, title, dockable, target) {
    const life = new AbortController();
    const props = {title, content(root, signal) {
      stats.logs.push(['mount', title]);
      const ta = document.createElement('textarea'), cv = document.createElement('canvas'), frame = document.createElement('iframe'), anchor = document.createElement('button');
      ta.setAttribute('aria-label', title + ' draft'); ta.value = 'draft-abcdef';
      cv.width=60; cv.height=30; cv.getContext('2d').fillRect(4,4,8,8);
      frame.srcdoc='<p>embedded editor</p>'; frame.style.height='45px';
      anchor.textContent='Widget popup'; anchor.dataset.widgetPopup=''; anchor.onclick=()=>ctx.ui.openPopover(anchor,{ title: 'Nested widget popup', content(popup) {
        const menuAnchor = document.createElement('button'); menuAnchor.textContent='Open nested menu'; menuAnchor.dataset.widgetNestedMenu=''; popup.append(menuAnchor);
        menuAnchor.onclick=()=>ctx.ui.openMenu(menuAnchor, { label:'Widget menu', items:[{key:'no-op',label:'No-op',onSelect(){}}] }, {signal:ctx.signal});
      } }, {signal:ctx.signal});
      const scroller = document.createElement('div'); scroller.setAttribute('data-widget-scroll','');
      scroller.style.cssText='height:80px;overflow:auto'; const spacer=document.createElement('div'); spacer.style.height='250px'; scroller.append(spacer);
      root.append(ta,cv,frame,anchor,scroller);
      stats.opens[title]={root,ta,cv,frame,signal,life,scroller};
      return () => { stats.logs.push(['cleanup',title]); };
    },onClose(){stats.logs.push(['close',title]);}};
    const options = {signal:life.signal, dockable};
    return target ? ctx.ui[method](target, props, options) : ctx.ui[method](props, options);
  }
  const remembered = (id, title, presentation, dockable = true) => ctx.registerPageWindow({ id, title, presentation, dockable, mount(root, context) {
    const input = document.createElement('input'); input.setAttribute('aria-label', title + ' draft'); root.append(input);
    stats.logs.push(['mount',title]); stats.opens[title]={root,input,signal:context.signal};
    return () => { stats.logs.push(['cleanup',title]); };
  }});
  const savedFloat = remembered('remembered-float', 'Remembered float', 'floating');
  const savedCover = remembered('remembered-cover', 'Remembered cover', 'surface');
  const ordinaryFloat = remembered('ordinary-float', 'Ordinary float', 'floating', false);
  action('ordinary-float', 'Open ordinary float', () => ordinaryFloat.open());
  action('remembered-float', 'Open remembered float', () => savedFloat.open());
  action('remembered-cover', 'Open remembered cover', context => savedCover.open(context.surfaceTarget), 'top-bar');
  action('float', 'Open dockable window', () => open('openFloatingWindow', 'Window proof', true));
  action('cover', 'Open dockable cover', () => open('openSurface', 'Cover proof', true));
  action('plain', 'Open ordinary cover', () => open('openSurface', 'Plain proof', false));
  action('other', 'Open other tab', () => ctx.ui.openSidePanel({title:'Other tab', content:document.createElement('div')}, {signal:ctx.signal}));
  action('capture', 'Capture dock target', context => { captured=context.surfaceTarget; }, 'top-bar');
  action('use', 'Use old dock target', () => {
    try { open('openFloatingWindow','Stale proof',true,captured); } catch (e) { stats.stale=e.message; }
  });
  action('inspect-transcript', 'Inspect replay transcript', context => { stats.transcript = context.view.transcript.map(row => row.id); }, 'top-bar');
  ctx.registerTranscriptEntryAction({ id: 'inspect-entry',
    button: entry => entry.kind === 'artifact' ? {label:'Inspect replay artifact'} : null,
    run: ({entry, signal}) => { stats.entries.push({id:entry.id, signal}); }
  });
}`);
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const at = "2026-11-01T00:00:00.000Z";
	const teach = (id, content) => ({ id, role: "assistant", api: "openai-completions", provider: "custom", model: "synthetic", usage, content, stopReason: "stop", timestamp: 2 });
	const tree = { nodes: [{ id: "alpha", title: "Alpha" }, { id: "beta", title: "Beta" }], edges: [{ from: "alpha", to: "beta" }], version: 1 };
	json(path.join(data, "chats", chat + ".json"), { version: 1, id: chat, title: "Dock smoke lesson", kind: "teach", createdAt: at, updatedAt: at, tree, messages: [
		{ id: "u", role: "user", content: "Synthetic lesson", timestamp: 1 },
		teach("plan", [{ type: "toolCall", id: "plan_init_call", name: "plan_init", arguments: { tree } }]),
		{ id: "plan_result", role: "toolResult", toolCallId: "plan_init_call", toolName: "plan_init", content: [{ type: "text", text: "ok" }], details: { ok: true, tree }, isError: false, timestamp: 2 },
		teach("teaching", [{ type: "text", text: "The teaching passage belongs to Alpha." }, { type: "toolCall", id: "alpha_check", name: "quiz", arguments: { type: "check", nodeId: "alpha", question: "Can Plan follow its link?", options: [{ label: "Yes" }, { label: "No" }], correctAnswer: "Yes", explanation: "Yes." } }]),
		{ id: "next_step", role: "user", content: "Continue to Beta.", timestamp: 3 },
		{ ...teach("beta", [{ type: "text", text: "The current teaching passage belongs to Beta." }]), timestamp: 4 },
	] });
	const demoHtml = `<!doctype html><body style="margin:0;height:160px"><button id="count" onclick="this.textContent = Number(this.textContent) + 1">0</button></body>`;
	json(path.join(data, "chats", demoChat + ".json"), { version: 1, id: demoChat, title: "Demo dock smoke", kind: "teach", createdAt: at, updatedAt: at, messages: [
		{ id: "u", role: "user", content: "Synthetic lesson", timestamp: 1 },
		...['Counter demo', 'Another demo'].map((title, i) => buildSubagentSteer(
			{ id: `demo${i}`, kind: "demo", toolCallId: `demo_call${i}` }, { title, html: demoHtml, tested: true },
		)),
	] });
	const beforeReplay = { id: "before", role: "user", timestamp: 1, content: "Before the demos" };
	const afterReplay = { id: "after", role: "user", timestamp: 3, content: "After the demos" };
	const replayDemos = ["First replay demo", "Second replay demo"].map((title, i) => buildSubagentSteer(
		{ id: `replay${i}`, kind: "demo", toolCallId: `replay_call${i}` }, { title, html: demoHtml, tested: true },
	));
	json(path.join(data, "chats", replayChat + ".json"), { version: 1, id: replayChat, title: "Replay dock smoke", kind: "teach",
		createdAt: at, updatedAt: at, messages: [beforeReplay] });
	const requestedPort = Number(process.env.LH_DOCK_SMOKE_PORT ?? 0);
	assert.ok(Number.isInteger(requestedPort) && requestedPort >= 0 && requestedPort <= 65535, "Invalid LH_DOCK_SMOKE_PORT");
	const listener = net.createServer(); listener.listen(requestedPort, "127.0.0.1"); await once(listener, "listening");
	const port = listener.address().port;
	await new Promise(resolve => listener.close(resolve));
	const origin = `http://127.0.0.1:${port}`;
	server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
	server.stdout.on("data", chunk => { logs += chunk; }); server.stderr.on("data", chunk => { logs += chunk; });
	for (const end = Date.now() + 60_000; !logs.includes("Ready in"); await wait(100)) assert.ok(Date.now() < end && server.exitCode === null, "Dev server startup");
	browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: path.join(home, "chrome"), env, args: ["--disable-background-networking", "--disable-sync", "--no-default-browser-check"] });
	const page = await browser.newPage();
	await page.setViewport({ width: 1440, height: 900 }); page.setDefaultTimeout(15_000);
	const errors = [], writes = [];
	page.on("pageerror", error => errors.push(error.message));
	await page.setRequestInterception(true);
	page.on("request", request => {
		const url = new URL(request.url());
		if (url.protocol === "about:" || url.protocol === "data:") return request.continue();
		if (url.origin !== origin) return request.abort();
		if (request.method() === "POST" && /^\/api\/(?:chat$|stt|chats\/[^/]+\/side-chats)/.test(url.pathname)) { writes.push(url.pathname); return request.abort(); }
		return request.continue();
	});
	const visible = selector => page.waitForSelector(selector, { visible: true });
	const absent = selector => page.waitForSelector(selector, { hidden: true });
	const click = async selector => { await visible(selector); await page.click(selector); };
	const action = label => click(`button[aria-label="${label}"]`);
	const gotoChat = () => page.goto(`${origin}/chat/${chat}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
	const float = '[data-testid="plugin-floating-window"]';
	const cover = '[data-plugin-session-surface-frame]';
	const helper = '[data-testid="side-thread-input"]';
	const panel = '[data-right-panel]:not([hidden])';
	const header = `${panel} [data-right-panel-header]`;
	const select = async title => {
		const tab = `${header} [data-right-panel-tab-slot]:not([hidden]) [role="tab"][title="${title}"]`;
		if (await page.$(tab)) await click(tab);
		else {
			await click(`${header} [data-right-panel-more]`);
			await click(`[data-testid="right-panel-more-menu"] [role="menuitem"][title="${title}"]`);
		}
	};
	const close = title => click(`${header} [data-right-panel-tab-close][aria-label="Close ${title}"]`);
	const noPlacementControls = async () => {
		assert.equal(await page.$('[data-page-widget-pin], [data-right-panel-unpin], [data-right-panel-native-pin]'), null);
	};
	const plan = '[data-right-panel] [data-testid="plan-popup"]';
	const planChip = '[data-testid="plan-chip"]';
	const region = title => `[data-right-panel] [role="region"][aria-label="${title}"]`;
	const counts = title => page.evaluate(title => Object.fromEntries(['mount', 'cleanup', 'close'].map(kind => [kind, window.__dockSmoke.logs.filter(row => row[0] === kind && row[1] === title).length])), title);
	await gotoChat(); await visible(planChip);
	await page.evaluate(() => document.fonts.ready.then(() => {}));
	assert.ok(await page.evaluate(() => [...document.fonts].some(font => font.status === "loaded" && /Source Sans 3/.test(font.family)) && [...document.fonts].some(font => font.status === "loaded" && /JetBrains Mono/.test(font.family))), "Actual app prose and UI fonts loaded");
	await action('Open ordinary cover'); await visible(cover); await absent(panel);
	await noPlacementControls();
	await click(`${cover} [data-page-surface-corner-close]`); await absent(cover);

	await action('Capture dock target');
	await action('Open dockable window'); await visible(region('Window proof'));
	await absent(float); await noPlacementControls();
	const draft = '[aria-label="Window proof draft"]';
	const beforeClose = await counts('Window proof');
	assert.equal(beforeClose.mount - beforeClose.cleanup, 1);
	await page.waitForFunction(() => window.__dockSmoke.opens['Window proof'].frame.contentDocument?.querySelector('p'));
	await page.evaluate(() => {
		const widget = window.__dockSmoke.opens['Window proof'];
		window.__savedWidget = widget;
		window.__savedFrame = widget.frame.contentDocument;
		widget.scroller.scrollTop = 42;
		window.__savedFrame.querySelector('p').textContent = 'live iframe edit';
	});
	await page.focus(draft); await page.keyboard.press('End'); await page.keyboard.type(' retained');
	await action('Open other tab'); await absent(draft);
	await page.focus(`${header} [role="tab"][aria-selected="true"]`);
	await page.keyboard.press('ArrowLeft'); await visible(draft);
	await page.waitForFunction(() => document.activeElement?.textContent === 'Window proof');
	await action('Hide right panel'); await absent(panel);
	await action('Show right panel'); await visible(draft);
	assert.ok(await page.evaluate(() => {
		const w = window.__savedWidget;
		return w === window.__dockSmoke.opens['Window proof'] && w.root.isConnected && !w.signal.aborted &&
			w.ta.value === 'draft-abcdef retained' && w.cv.getContext('2d').getImageData(5, 5, 1, 1).data[3] === 255 &&
			w.scroller.scrollTop === 42 && w.frame.contentDocument === window.__savedFrame &&
			window.__savedFrame.querySelector('p').textContent === 'live iframe edit';
	}), 'switching and hiding keep the same DOM, canvas, draft, lifetime, scroll and iframe');
	assert.deepEqual(await counts('Window proof'), beforeClose);
	await close('Window proof'); await absent(draft);
	assert.deepEqual(await counts('Window proof'), { mount: beforeClose.mount, cleanup: beforeClose.cleanup + 1, close: 1 });
	await close('Other tab'); await absent(panel);

	await action('Open dockable cover'); await visible(region('Cover proof')); await absent(cover);
	await noPlacementControls();
	const beforeAbort = await counts('Cover proof');
	await click(`${region('Cover proof')} [data-widget-popup]`);
	await click('[data-widget-nested-menu]');
	await visible('[role="menu"][aria-label="Widget menu"]');
	await page.evaluate(() => window.__dockSmoke.opens['Cover proof'].life.abort());
	await absent(region('Cover proof')); await absent('[role="menu"][aria-label="Widget menu"]');
	assert.deepEqual(await counts('Cover proof'), { ...beforeAbort, cleanup: beforeAbort.cleanup + 1 });

	await click(planChip); await visible(plan); await visible(planTabClose); await noPlacementControls();
	const link = `${plan} a[href="#message-teaching"]`;
	await visible(link); await click(link); await visible(plan);
	await page.waitForFunction(() => location.hash === '#message-teaching');
	const graph = `${plan} [data-plan-viewport] > div:first-child`;
	const fitted = await page.$eval(graph, el => el.style.transform);
	await page.focus(`${plan} [aria-label="Zoom in"]`); await page.keyboard.press('Enter');
	await page.waitForFunction((graph, fitted) => document.querySelector(graph).style.transform !== fitted, {}, graph, fitted);
	const zoomed = await page.$eval(graph, el => el.style.transform);
	await action('Hide right panel'); await absent(panel);
	await action('Show right panel'); await visible(link);
	assert.equal(await page.$eval(graph, el => el.style.transform), zoomed, 'revealing a hidden Plan retains the live zoom');
	await page.focus(link); await page.keyboard.press('Enter'); await visible(plan);
	await action('Open dockable cover'); await visible(region('Cover proof'));
	const beforeLeave = await counts('Cover proof');
	await click('[aria-label="Home"]');
	await page.waitForFunction(() => location.pathname === '/'); await absent(panel);
	await action('Use old dock target');
	assert.match(await page.evaluate(() => window.__dockSmoke.stale ?? ''), /Surface target is no longer active/);
	assert.equal((await counts('Cover proof')).cleanup, beforeLeave.cleanup + 1);
	assert.equal((await counts('Cover proof')).close, beforeLeave.close);
	await click(`button[data-session-id="${chat}"]`); await visible(plan); await absent(region('Cover proof'));
	assert.ok(await page.$eval(plan, el => !el.contains(document.activeElement)), 'restored Plan does not take focus');
	await click(planTabClose); await absent(plan);

	// Registered dockable windows remember tab order/visibility, not content.
	await action('Open remembered float'); await visible(region('Remembered float'));
	await page.type('[aria-label="Remembered float draft"]', 'not saved');
	await action('Open remembered cover'); await visible(region('Remembered cover'));
	await action('Hide right panel'); await absent(panel);
	await gotoChat(); await visible(planChip);
	await page.waitForSelector(`[data-right-panel][hidden] [role="region"][aria-label="Remembered cover"]`);
	await absent(float); await absent(cover);
	await action('Show right panel'); await visible(region('Remembered cover'));
	await select('Remembered float'); await visible(region('Remembered float'));
	assert.equal(await page.$eval('[aria-label="Remembered float draft"]', input => input.value), '');
	await close('Remembered float'); await close('Remembered cover'); await absent(panel);

	// Opting out still opens a real floating window with remembered geometry.
	const ordinary = `${float}[aria-label="Ordinary float"]`;
	const rect = selector => page.$eval(selector, el => el.getBoundingClientRect().toJSON());
	await action('Open ordinary float'); await visible(ordinary); await noPlacementControls();
	const initial = await rect(ordinary);
	const grip = await rect(`${ordinary} [data-floating-resize="se"]`);
	await page.mouse.move(grip.x + 5, grip.y + 5); await page.mouse.down();
	await page.mouse.move(grip.x + 48, grip.y + 42, { steps: 4 }); await page.mouse.up();
	await page.waitForFunction((selector, session, before) => {
		const rect = document.querySelector(selector)?.getBoundingClientRect();
		const layout = JSON.parse(localStorage.getItem('lh:right-panel-layout') ?? 'null')?.views.find(view => view.key[1] === session)?.layout;
		const frame = layout?.floating?.find(entry => entry.id.at(-1) === 'ordinary-float')?.frame;
		return rect && frame && rect.width > before.width && rect.height > before.height &&
			['x', 'y', 'width', 'height'].every(key => Math.abs(rect[key] - frame[key]) <= 1);
	}, {}, ordinary, chat, initial);
	const savedFrame = await rect(ordinary);
	await gotoChat(); await visible(ordinary);
	const restoredFrame = await rect(ordinary);
	assert.ok(['x', 'y', 'width', 'height'].every(key => Math.abs(savedFrame[key] - restoredFrame[key]) <= 1));
	assert.ok(await page.$eval(ordinary, el => !el.contains(document.activeElement)), 'restored ordinary float does not take focus');
	await click(`${ordinary} [data-floating-window-close]`); await absent(ordinary);

	const earlierStep = '[data-testid="side-conversation-button"][data-side-segment-id="plan"]';
	const currentStep = `${sideChatPanel} [data-testid="side-current-step"]`;
	const assertSideDraft = async text => {
		await page.waitForFunction((selector, value) => document.querySelector(selector)?.value === value, {}, helper, text);
	};
	await click(earlierStep); await visible(sideChatPanel); await visible(sideChatTab);
	await visible(currentStep);
	await page.type(helper, 'Earlier step draft');
	await action('Hide right panel'); await absent(panel);
	await click(sideChatOpen); await visible(sideChatPanel);
	await assertSideDraft('Earlier step draft');
	await click(currentStep); await absent(currentStep); await assertSideDraft('');
	await page.type(helper, 'Current step draft');
	await click(earlierStep); await visible(currentStep); await assertSideDraft('Earlier step draft');
	await click(sideChatClose); await absent(sideChatPanel); await visible(sideChatOpen);
	await click(sideChatOpen); await visible(currentStep); await assertSideDraft('Earlier step draft');
	await click(currentStep); await absent(currentStep); await assertSideDraft('Current step draft');
	await gotoChat(); await visible(sideChatPanel);
	assert.ok(await page.$eval(sideChatPanel, el => !el.contains(document.activeElement)), 'restored Side Chat does not take focus');
	await click(sideChatClose); await absent(sideChatPanel);
	const gotoDemos = () => page.goto(`${origin}/chat/${demoChat}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
	const demoOpen = title => click(`[aria-label="Open ${title} in right panel"]:not([disabled])`);
	const iframe = '[data-testid="demo-iframe"]';
	const counter = `${iframe}[title="Counter demo"]`;
	const demoPanel = `${panel} ${counter}`;
	const demoInline = `[data-page-main-body] ${counter}`;
	const counterFrame = async selector => (await (await visible(selector)).contentFrame());
	const emitError = async selector => (await counterFrame(selector)).evaluate(() => {
		window.dispatchEvent(new ErrorEvent("error", { message: "fixture error" }));
	});
	const expectCount = async (selector, count) => {
		const frame = await counterFrame(selector);
		await frame.waitForFunction(value => document.querySelector("#count")?.textContent === value, {}, String(count));
	};
	await page.setViewport({ width: 640, height: 750 });
	await gotoDemos();
	await click('[aria-label="Open Counter demo inline"]:not([disabled])'); await expectCount(demoInline, 0);
	await (await counterFrame(demoInline)).click('#count'); await expectCount(demoInline, 1);
	await action('Hide Counter demo inline'); await absent(demoInline);
	await page.setViewport({ width: 1440, height: 900 });
	await gotoDemos(); await visible('[data-testid="demo-preview"]');
	assert.equal(await page.$(iframe), null, 'opening a session does not execute its demos');
	const opener = '[data-testid="demo-preview"][aria-label="Open Counter demo in right panel"]:not([disabled])';
	await visible(opener); await page.focus(opener); await page.keyboard.press('Enter');
	await visible(demoPanel);
	assert.ok(await page.$eval(demoPanel, el => el.clientHeight > 160), 'a docked demo gets the available viewport');
	assert.ok(await page.$eval(demoPanel, el => {
		const footer = el.nextElementSibling;
		return footer?.matches('[data-testid="demo-actions"]') && footer.getBoundingClientRect().top >= el.getBoundingClientRect().bottom - 1;
	}), 'the docked action strip sits below the demo canvas');
	await (await counterFrame(demoPanel)).click("#count");
	await demoOpen('Another demo'); await absent(demoPanel);
	assert.equal((await page.$$(iframe)).length, 2);
	await demoOpen('Counter demo'); await expectCount(demoPanel, 1);
	await action('Hide right panel'); await absent(panel);
	await demoOpen('Counter demo'); await expectCount(demoPanel, 1);
	await emitError(demoPanel);
	const chip = '[data-testid="demo-error-chip"]';
	const panelChip = `${panel} ${chip}`;
	await visible(panelChip);
	assert.match(await page.$eval(panelChip, element => element.textContent), /fixture error/);
	assert.equal(await page.$(demoInline), null, 'desktop has no alternate inline iframe');
	assert.equal(await page.$('[aria-label="Show Counter demo inline"]'), null);
	await noPlacementControls();
	await select('Another demo'); await absent(demoPanel);
	await select('Counter demo'); await expectCount(demoPanel, 1); await visible(panelChip);
	await close('Counter demo'); await absent(counter);
	await demoOpen('Counter demo'); await expectCount(demoPanel, 0);
	await close('Counter demo');
	const another = `${panel} ${iframe}[title="Another demo"]`;
	await (await counterFrame(another)).evaluate(() => document.querySelector('#count').click());
	await expectCount(another, 1);
	const sessionRow = chatId => `[data-testid="session-row"][data-session-id="${chatId}"]`;
	const openSidebar = 'button[aria-label="Open sidebar"]:not([aria-hidden="true"])';
	if (await page.$(openSidebar)) await click(openSidebar);
	await click(sessionRow(chat)); await visible('[data-testid="plan-chip"]');
	assert.equal(await page.$(iframe), null, 'the live demo does not cross the session boundary');
	await click(sessionRow(demoChat));
	await expectCount(another, 0);
	assert.equal(await page.$(`${iframe}[title="Counter demo"]`), null, 'closed tab stays closed on return');
	await gotoDemos(); await expectCount(another, 0);

	// Drive a real Chat attachment with synthetic SSE. There is a paint
	// after the replay reset but before either marker arrives again.
		await page.evaluateOnNewDocument(({ chatId, demos, before, after }) => {
		if (location.pathname !== `/chat/${chatId}`) return;
		let events, active = false, recovering = false, settled = false;
		window.EventSource = class extends EventTarget {
			constructor(url) { super(); if (url === '/api/events') events = this; }
			addEventListener(name, callback, options) {
				super.addEventListener(name, callback, options);
				if (name === 'turn-started') window.__demoReplayStart = () => {
					active = true;
					events.dispatchEvent(new MessageEvent(name, { data: JSON.stringify({ chatId }) }));
				};
			}
			close() {}
		};
		const realFetch = window.fetch;
		const encoder = new TextEncoder();
		const wire = value => encoder.encode(`data: ${JSON.stringify(value)}\n\n`);
		const base = `/api/chats/${chatId}`;
		const send = (stream, messages) => messages.forEach(message => stream.enqueue(wire({ type: 'message_start', message })));
		window.fetch = async (request, init) => {
			if (request === `${base}/stream`) return new Response(new ReadableStream({ start(stream) {
				if (!recovering) {
					send(stream, [...demos, after]);
					window.__demoReplayDrop = () => { recovering = true; stream.error(new Error('Fixture stream interrupted')); };
				} else {
					window.__demoReplayResume = () => send(stream, demos);
					window.__demoReplaySettle = () => { settled = true; stream.enqueue(wire({ type: 'turn-settled' })); stream.close(); };
				}
			} }));
			const response = await realFetch(request, init);
			if (request !== base) return response;
			const record = await response.json();
			return Response.json({ ...record, turnInFlight: active && !settled, messages: settled ? [before, ...demos, after] : recovering ? [before, after] : [before] });
		};
	}, { chatId: replayChat, demos: replayDemos, before: beforeReplay, after: afterReplay });
	await page.goto(`${origin}/chat/${replayChat}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
	await page.waitForFunction(() => typeof window.__demoReplayStart === 'function');
	await page.evaluate(() => window.__demoReplayStart());
	const replayTitles = ['First replay demo', 'Second replay demo'];
	const replaySelectors = replayTitles.map(title => `[data-right-panel] ${iframe}[title="${title}"]`);
	for (const [i, title] of replayTitles.entries()) {
		await demoOpen(title);
		const selector = replaySelectors[i];
		await expectCount(selector, 0);
		await (await counterFrame(selector)).click('#count');
		await expectCount(selector, 1);
	}
	const artifactAction = '[aria-label="Inspect replay artifact"]';
	await visible(artifactAction);
	await page.$eval(artifactAction, button => button.click());
	assert.equal(await page.evaluate(() => window.__dockSmoke.entries.length), 1);
	await page.evaluate(selectors => { window.__keptDemos = selectors.map(selector => {
		const node = document.querySelector(selector); return [node, node.contentWindow];
	}); }, replaySelectors);
	const expectLiveDemos = async () => {
		for (const [i, title] of replayTitles.entries()) {
			await select(title);
			await expectCount(replaySelectors[i], 1);
		}
		assert.ok(await page.evaluate(selectors => selectors.every((selector, i) => {
			const node = document.querySelector(selector);
			return node === window.__keptDemos[i][0] && node.contentWindow === window.__keptDemos[i][1];
		}), replaySelectors));
	};
	await page.evaluate(() => window.__demoReplayDrop());
	await page.waitForFunction(() => typeof window.__demoReplayResume === 'function');
	await page.waitForFunction(selector => window.__dockSmoke.entries[0].signal.aborted && !document.querySelector(selector), {}, artifactAction);
	await action('Hide right panel');
	await action('Inspect replay transcript');
	await action('Show right panel');
	assert.deepEqual(await page.evaluate(() => window.__dockSmoke.transcript), ['before', 'after']);

	await expectLiveDemos();
	await page.evaluate(() => window.__demoReplayResume());
	await visible(artifactAction);
	await page.$eval(artifactAction, button => button.click());
	assert.ok(await page.evaluate(() => {
		const [old, fresh] = window.__dockSmoke.entries;
		return old.signal.aborted && !fresh.signal.aborted && old.id !== fresh.id;
	}));
	await expectLiveDemos();
	await page.evaluate(() => window.__demoReplaySettle());
	await page.waitForFunction(() => window.__dockSmoke.entries[1].signal.aborted);
	await expectLiveDemos();
	assert.deepEqual(errors, []); assert.deepEqual(writes, []);
	console.log(`Desktop widget, Plan, Side Chat and demo tabs; ordinary window geometry; mobile inline demos; and replay passed on ${await browser.version()} (real fonts).`);
} catch (error) {
	console.error(logs); throw error;
} finally {
	if (browser) await boundedSmokeOperation(() => browser.close(), 5_000, undefined);
	if (server?.pid) await stopOwnedSmokeServer(server);
	fs.rmSync(home, { recursive: true, force: true });
}
