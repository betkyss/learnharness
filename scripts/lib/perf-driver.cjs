"use strict";

const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { setTimeout: sleep } = require('node:timers/promises');
const { install } = require('./perf-renderer.cjs');

const LONG = 'chat_long', SHORT = 'chat_short', MID = 'chat_mid';
const COVER = '[data-session-surface-mounts] [data-testid="plan-popup"]';
const SVG = `${COVER} [data-plan-viewport] svg[aria-label="Plan diagram"]`;
const PANEL = '[data-session-surface] [data-right-panel]';
const FIND = '[data-testid="session-find"]';
const S = {
	cover: COVER, svg: SVG, chip: '[data-testid="plan-chip"]', x: `${COVER} [data-testid="plan-popup-close"]`,
	firstLink: `${SVG} a:is([aria-label="Шаг 1: Go to teaching step"], [aria-label="Этап 1: работа команды: Go to teaching step"])`,
	marker: 'МаякНачала',
	transcript: '[data-session-find-root]', loading: '[data-testid="chat-route-loading"]',
	find: FIND, findInput: `${FIND} input[aria-label="Find in session"]`, findCount: '[data-testid="session-find-count"]',
	findClose: `${FIND} [aria-label="Close Find"]`, settings: '[data-testid="settings-dialog"]',
	settingsOpen: '[data-testid="settings-entry"]', settingsClose: '[data-testid="settings-close"]',
	appearance: '[data-testid="settings-nav-appearance"]',
	panel: PANEL, sideInput: `${PANEL} [data-testid="side-thread-input"]`, sideOpen: '[aria-label="Open Side Chat"]',
	sideAction: '[data-testid="side-conversation-button"]', hide: `${PANEL} [aria-label="Hide right panel"]`,
	show: '[data-right-panel-reveal][aria-label="Show right panel"]',
	sideX: `${PANEL} [data-right-panel-tab-close]:is([aria-label="Close Side Chat"], [aria-label="Close side conversation"])`,
	sidebarOpen: '[aria-label="Open sidebar"][aria-hidden="false"]',
};
const type = (type, extra) => ({ type, ...extra });
const planReady = type('plan', { links: 15 });
const chatReady = id => type('chat', { id });
const round = n => Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
const max = values => values.length ? round(Math.max(...values)) : null;
const now = () => performance.now();
const chord = process.platform === 'darwin' ? 'meta' : 'control';
class Failure extends Error {}
const must = (value, reason) => { if (!value) throw new Failure(reason); return value; };
const reason = error => error instanceof Failure ? error.message : 'Electron/renderer call failed';

// Include a frame gap that overlaps the start; drop gaps wholly outside the
// operation. A long task means Chromium's >=50 ms main-thread entry, not GPU.
function telemetry(run, start, end) {
	const frames = run.frames.filter(([t]) => t <= end);
	const gaps = frames.slice(1).flatMap(([t], i) => t >= start ? [t - frames[i][0]] : []);
	const sorted = [...gaps].sort((a, b) => a - b);
	const tasks = run.longTasks?.filter(([t, duration]) => t <= end && t + duration >= start);
	return { frameGaps: gaps.length, maxFrameGapMs: max(gaps), p95FrameGapMs: round(sorted[Math.ceil(sorted.length * .95) - 1]),
		framesOver25Ms: gaps.filter(gap => gap > 25).length, framesOver50Ms: gaps.filter(gap => gap > 50).length,
		maxRafLagMs: max(frames.filter(([t]) => t >= start).map(([t, callback]) => callback - t)),
		longTasks: tasks?.length ?? null, maxLongTaskMs: tasks ? max(tasks.map(([, duration]) => duration)) : null,
		domBefore: run.domBefore, domAfter: run.domAfter };
}

class Driver {
	constructor(win, Menu, config, emit) {
		Object.assign(this, { win, Menu, config, emit, wc: win.webContents, failures: 0, samples: 0 });
	}
	async evaluate(code, limit = this.config.timeout + 2000) {
		let timer;
		try {
			return await Promise.race([this.wc.executeJavaScript(code), new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Failure('renderer IPC timed out')), limit);
			})]);
		} finally { clearTimeout(timer); }
	}
	call(method, ...args) { return this.evaluate(`window.__lhPerf.${method}(...${JSON.stringify(args)})`); }
	async wait(method, args, label, timeout = this.config.timeout) {
		const end = now() + timeout;
		do {
			const value = await this.call(method, ...args);
			if (value) return value;
			await sleep(25);
		} while (now() < end);
		throw new Failure(label);
	}
	check(spec) { return this.call('check', spec); }
	async load(id) {
		// Fresh document/app state for each cold history scenario; one fresh
		// Electron profile per invocation, ordinary caches within that run.
		await this.win.loadURL(`${this.config.url}/chat/${id}`);
		this.win.focus();
		this.wc.focus();
		await this.evaluate(`(${install.toString()})(${JSON.stringify(S)})`);
		await this.wait('check', [chatReady(id)], 'chat did not reach ready state');
		// Estimate the renderer->main monotonic-clock offset using the
		// tightest round trip; never use wall clocks or include IPC return
		// latency in the input-to-frame samples.
		this.clock = { uncertainty: Infinity };
		for (let i = 0; i < 7; i++) {
			const before = now(), renderer = await this.call('now'), after = now();
			const uncertainty = (after - before) / 2;
			if (uncertainty < this.clock.uncertainty) this.clock = { offset: (before + after) / 2 - renderer, uncertainty };
		}
		await sleep(200);
	}
	async target(selector, scroll = false) { return this.wait('hits', [selector, scroll], 'control is missing, disabled or occluded'); }
	clickAt(point) {
		// sendInputEvent uses window DIPs, elementFromPoint uses CSS px.
		const z = this.wc.getZoomFactor(), x = Math.round(point.x * z), y = Math.round(point.y * z);
		this.wc.sendInputEvent({ type: 'mouseMove', x, y });
		this.wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
		this.wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
	}
	key(keyCode, modifiers = []) {
		this.wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
		this.wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
	}
	async arm(spec, timeout = this.config.timeout) {
		must(this.win.isFocused() && !this.win.isMinimized(), 'benchmark window lost focus');
		must(await this.call('arm', spec, timeout), 'no baseline animation frame');
	}
	record(name, result, context = {}) {
		this.samples++;
		if (!result.ok) this.failures++;
		this.emit({ type: 'sample', group: this.group, repetition: this.rep, name, ...context, ...result });
		return result.ok;
	}
	async scope(name, fn, context = {}) {
		try { await fn(); return true; }
		catch (error) { return this.record(name, { ok: false, error: reason(error) }, context); }
	}
	result(run, start) {
		const zero = start - this.clock.offset;
		const relative = t => t == null ? null : round(t - zero);
		const ok = run.ok && run.visible;
		return { ok, ...(!ok ? { error: run.reason ?? 'renderer not visible' } : {}),
			conditionMs: relative(run.conditionAt), nextRafMs: relative(run.nextRafAt), observedMs: relative(run.stop),
			clockUncertaintyMs: round(this.clock.uncertainty), milestonesMs: Object.fromEntries(
				Object.entries({ ...run.marks, ...run.events }).map(([label, t]) => [label, relative(t)])),
			state: run.detail, ...telemetry(run, zero, run.nextRafAt ?? run.stop) };
	}
	async measure(name, spec, action, context) {
		try {
			await this.arm(spec);
			const start = now();
			const extra = action(start);
			if (extra?.then) await extra;
			const row = this.result(await this.call('done'), start);
			if (spec.type === 'zoom' && Math.abs(extra.mainFactor - spec.factor) >= .001) {
				row.ok = false;
				row.error = 'main-process zoom factor did not reach expected step';
			}
			return this.record(name, { ...row, ...(extra?.then ? {} : extra) }, context);
		} catch (error) { return this.record(name, { ok: false, error: reason(error) }, context); }
	}
	async click(name, selector, spec, scroll = false, context) {
		let point;
		try { point = await this.target(selector, scroll); }
		catch (error) { return this.record(name, { ok: false, error: reason(error) }, context); }
		return this.measure(name, spec, () => this.clickAt(point), context);
	}
	async recoverPlan() {
		if (await this.check(type('planClosed'))) return;
		this.key('Escape');
		await this.wait('check', [type('planClosed')], 'could not dismiss plan');
	}
	async plan() {
		await this.load(LONG);
		let previousX;
		await this.scope('plan.x.setup', async () => {
			await this.click('plan.open.cold', S.chip, planReady);
			previousX = await this.target(S.x);
			await this.measure('plan.close.x', type('planClosed'), () => this.clickAt(previousX));
		});
		await this.scope('plan.immediate.setup', async () => {
			must(previousX, 'no previous close-button coordinates');
			await this.recoverPlan();
			const chip = await this.target(S.chip);
			let closeDispatchMs;
			// Same main-process turn, no wait for React, layout, or a new hit test.
			await this.measure('plan.open_then_immediate_x', type('planClosed', { immediate: true }), start => {
				this.clickAt(chip);
				closeDispatchMs = round(now() - start);
				this.clickAt(previousX);
				return { closeDispatchMs };
			});
		});
		await this.scope('plan.escape.setup', async () => {
			await this.recoverPlan();
			await this.click('plan.open.before_escape', S.chip, planReady);
			must(await this.check(type('plan')), 'plan did not open');
			await this.measure('plan.close.escape', type('planClosed'), () => this.key('Escape'));
		});
		await this.scope('plan.jump.setup', async () => {
			await this.recoverPlan();
			await this.click('plan.open.before_jump', S.chip, planReady);
			const hash = must(await this.call('link'), 'first teaching step link not found');
			await this.click('plan.jump.first_step', S.firstLink, type('jump', { hash }));
		});
	}
	async findOpen(context) { return this.measure('find.open.mod_f', type('findHistory'), () => this.key('F', [chord]), context); }
	async query(name, query, count, replace, context) {
		try {
			// Cmd-F itself triggers history expansion. Time that separately from
			// the query so a late history refresh can't silently select an old result.
			await this.wait('check', [type('findHistory')], 'Find could not mount full history');
			if (replace) await this.evaluate(`document.querySelector(${JSON.stringify(S.findInput)}).select()`);
			return this.measure(name, type('findResult', { query, count, visible: true }), () => this.wc.insertText(query), context);
		} catch (error) { return this.record(name, { ok: false, error: reason(error) }, context); }
	}
	async search() {
		await this.load(LONG);
		if (!await this.findOpen()) return;
		await this.query('find.unique.first_match', S.marker, 1, false);
		await this.query('find.common.first_match', 'поручение', 1112, true);
		await this.click('find.close.x', S.findClose, type('findClosed'));
	}
	async sidebarReady() {
		if (await this.check(type('sidebar'))) return;
		this.clickAt(await this.target(S.sidebarOpen));
		await this.wait('check', [type('sidebar')], 'sidebar did not open');
	}
	async sidebar() {
		for (const from of [SHORT, MID]) await this.scope('sidebar.setup', async () => {
			await this.load(from);
			await this.sidebarReady();
			await this.click('sidebar.switch_to_long', `[data-session-id="${LONG}"]`, type('chat', { id: LONG, sidebar: true }), true, { from });
		}, { from });
	}
	async settings(themes) {
		await this.load(LONG);
		await this.sidebarReady();
		if (!await this.click('settings.open', S.settingsOpen, type('settings'))) return;
		try {
			if (!themes || !await this.click('settings.appearance', S.appearance, type('appearance'))) return;
			await this.call('mockThemes', true);
			const initial = await this.call('previousTheme');
			for (const dark of initial.latte ? [true, false] : [false, true]) {
				const selector = `[data-testid="theme-card-${dark ? 'default' : 'catppuccin-latte'}"]`;
				const { background: oldBackground } = await this.call('previousTheme');
				await this.click(dark ? 'theme.dark' : 'theme.light', selector, type('theme', { selector, mode: dark ? 'dark' : 'light', oldBackground }), true, { persistence: 'mocked' });
			}
		} finally {
			if (themes) await this.call('mockThemes', false);
			await this.click('settings.close.x', S.settingsClose, type('settingsClosed'));
		}
	}
	async panelOpen(context) {
		if (await this.check(type('panelOpen'))) return true;
		const action = await this.call('hits', S.sideOpen) ? S.sideOpen : S.sideAction;
		return this.click('panel.open', action, type('panelOpen'), action === S.sideAction, context);
	}
	async panel() {
		await this.load(LONG);
		if (!await this.panelOpen()) return;
		if (await this.click('panel.hide', S.hide, type('panelHidden'))) {
			await this.click('panel.show', S.show, type('panelOpen'));
		}
		await this.click('panel.close.x', S.sideX, type('panelClosed'));
	}
	menu(label) {
		const view = this.Menu.getApplicationMenu()?.items.find(item => item.label === 'View');
		return must(view?.submenu?.items.find(item => item.label === label && item.enabled), 'zoom menu item missing');
	}
	zoomMenu(label) { this.menu(label).click({}, this.win, this.wc); }
	zoomDispatch(label, start) {
		this.zoomMenu(label);
		const mainFactor = this.wc.getZoomFactor();
		return { mainFactor, mainStepMs: round(now() - start) };
	}
	async zoomPair(base, withPanel, context) {
		for (const [label, factor] of [['Zoom In', 1.1], ['Zoom Out', 1]]) {
			await this.measure(`zoom.pair.${Math.round(factor * 100)}`, type('zoom', { base, factor, withPanel }),
				start => this.zoomDispatch(label, start), context);
		}
	}
	async zoomBurst(base, withPanel, context) {
		await this.arm(type('zoomBurst'), this.config.timeout);
		const steps = [];
		for (const [label, factor] of [['Zoom In', 1.1], ['Zoom In', 1.25], ['Zoom Out', 1.1], ['Zoom Out', 1]]) {
			const previous = steps.at(-1);
			if (previous) await sleep(Math.max(0, Math.ceil(previous.start + 65 - now())));
			const start = now();
			steps.push({ start, factor, ...this.zoomDispatch(label, start) });
		}
		await sleep(500);
		const run = await this.call('stop');
		for (const [i, step] of steps.entries()) {
			const zero = step.start - this.clock.offset, next = steps[i + 1];
			const boundary = next ? next.start - this.clock.offset : run.stop;
			const observations = run.observations.filter(o => o.t >= zero && o.t < boundary);
			const css = o => Math.abs(o.g.factor - step.factor) < .001;
			const dpr = o => Math.abs(o.g.dpr / base.dpr - step.factor) < .002;
			const visible = o => dpr(o) && o.g.mainW > 0 && o.g.mainH > 0 &&
				Math.abs(o.g.chipDeviceH - base.chipDeviceH * step.factor) <= 3 &&
				Math.abs(o.g.viewportW * o.g.dpr - base.viewportW * base.dpr) <= 4 && (withPanel ? o.g.panelW > 1 : o.g.panelW <= 1);
			const index = observations.findIndex(o => visible(o) && css(o));
			const ready = index < 0 ? undefined : observations[index], frame = index < 0 ? undefined : observations[index + 1];
			const ok = run.visible && Math.abs(step.mainFactor - step.factor) < .001 && !!frame && css(frame) && visible(frame);
			this.record(`zoom.burst.${i + 1}`, { ok, ...(!ok ? { error: 'expected zoom geometry and next rAF not seen in step window' } : {}),
				factor: step.factor, mainFactor: step.mainFactor, mainStepMs: step.mainStepMs,
				intervalMs: i ? round(step.start - steps[i - 1].start) : null, clockUncertaintyMs: round(this.clock.uncertainty),
				conditionMs: round(ready?.t - zero), nextRafMs: round(frame?.frame - zero), state: ready?.g,
				milestonesMs: { cssFactor: round(observations.find(css)?.t - zero), pixelRatio: round(observations.find(dpr)?.t - zero), geometry: round(observations.find(visible)?.t - zero) },
				...telemetry(run, zero, frame?.frame ?? boundary) }, context);
		}
	}
	async zoom() {
		for (const stage of ['baseline', 'after_plan', 'after_search']) for (const withPanel of [false, true]) {
			const context = { stage, withPanel };
			await this.scope('zoom.setup', async () => {
				this.zoomMenu('Actual Size');
				await this.load(LONG);
				if (stage === 'after_plan') {
					must(await this.click('zoom.setup.plan_open', S.chip, planReady, false, context), 'plan not ready');
					must(await this.click('zoom.setup.plan_close', S.x, type('planClosed'), false, context), 'plan not closed');
				} else if (stage === 'after_search') {
					must(await this.findOpen(context), 'Find did not open');
					must(await this.query('zoom.setup.find_common', 'поручение', 1112, false, context), 'Find did not yield 1112 visible-first matches');
					must(await this.click('zoom.setup.find_close', S.findClose, type('findClosed'), false, context), 'Find not closed');
				}
				if (withPanel) must(await this.panelOpen(context), 'side panel not ready');
				else if (await this.check(type('panelOpen'))) {
					must(await this.click('zoom.setup.panel_close', S.sideX, type('panelClosed'), false, context), 'side panel not closed');
				}
				const base = await this.call('geometry');
				must(await this.check(type('zoom', { base, factor: 1, withPanel })), '100% reference geometry not ready');
				await this.zoomPair(base, withPanel, context);
				this.zoomMenu('Actual Size');
				await this.wait('check', [type('zoom', { base, factor: 1, withPanel })], 'zoom did not reset to 100%');
				await this.zoomBurst(base, withPanel, context);
			}, context);
		}
	}
}

function worker(config, root, prefix) {
	const { app, Menu, session } = require('electron');
	const emit = row => process.stdout.write(prefix + JSON.stringify(row) + '\n');
	const dir = name => path.join(config.scratch, name);
	const chatPath = /^\/(?:api\/)?chats?\/([^/]+)/;
	for (const [key, name] of Object.entries({ home: 'home', appData: 'home', userData: 'profile', sessionData: 'session', crashDumps: 'crashes', temp: 'temp' })) app.setPath(key, dir(name));
	app.commandLine.appendSwitch('disable-background-networking');
	app.commandLine.appendSwitch('disable-sync');
	app.commandLine.appendSwitch('disk-cache-dir', dir('cache'));
	app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest((request, done) => {
		const u = new URL(request.url), chat = u.pathname.match(chatPath)?.[1];
		// No mutating requests (including interactions accidentally dispatched
		// to a wrong control) and no speculative reads of other transcripts.
		if (u.origin !== config.url || !['GET', 'HEAD', 'OPTIONS'].includes(request.method) ||
			(chat && ![LONG, MID, SHORT, 'new'].includes(chat))) return done({ cancel: true });
		if (request.resourceType === 'mainFrame' && u.pathname === '/') return done({ redirectURL: `${config.url}/chat/${LONG}` });
		done({ cancel: false });
	}));
	app.once('browser-window-created', (_event, win) => {
		win.webContents.once('did-finish-load', async () => {
			win.show();
			try {
				must(app.getPath('userData') === dir('profile-dev') && app.getPath('sessionData') === dir('session'), 'not a scratch Electron profile');
				const driver = new Driver(win, Menu, config, emit);
				emit({ type: 'run', url: config.url, groups: config.groups, repetitions: config.repetitions, timeoutMs: config.timeout,
					platform: process.platform, electron: process.versions.electron, windowDip: win.getContentSize(), burstTargetIntervalMs: 65,
					timing: 'main dispatch to renderer condition and following rAF, not compositor presentation' });
				for (let i = 1; i <= config.repetitions; i++) for (const group of config.groups) {
					driver.group = group;
					driver.rep = i;
					await driver.scope(`${group}.setup`, () => group === 'themes' || group === 'settings' ? driver.settings(group === 'themes') : driver[group]());
				}
				const { samples, failures } = driver;
				await new Promise(resolve => process.stdout.write(prefix + JSON.stringify({ type: 'summary', samples, failures }) + '\n', resolve));
				app.exit(failures ? 1 : 0);
			} catch (error) {
				emit({ type: 'fatal', error: reason(error) });
				app.exit(1);
			}
		});
	});
	require(path.join(root, 'electron', 'main.cjs'));
}

module.exports = { worker };
