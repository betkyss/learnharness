"use strict";

const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { setTimeout: sleep } = require('node:timers/promises');
const { createNotesCondition, allowsNotesRead, runNotes } = require('./perf-notes.cjs');
const { install } = require('./perf-renderer.cjs');

const LONG = 'chat_long', SHORT = 'chat_short', MID = 'chat_mid';
const COVER = '[data-session-surface-mounts] [data-testid="plan-popup"]';
const SVG = `${COVER} [data-plan-viewport] svg[aria-label="Plan diagram"]`;
const PANEL = '[data-session-surface] [data-right-panel]';
const FIND = '[data-testid="session-find"]';
const SIDEBAR = '[data-session-sidebar][aria-hidden="false"]';
const SETTINGS = '[data-testid="settings-dialog"]';
const KNOWLEDGE = '[data-testid="chain-table-overlay"]';
const WINDOW_DIP = [948, 1033];
const LESSONS = [SHORT, MID, LONG];
const ENTRY_TEXT = 'benchmark draft text '.repeat(100).slice(0, 1999) + 'a';
const S = {
	cover: COVER, svg: SVG, chip: '[data-testid="plan-chip"]', x: `${COVER} [data-testid="plan-popup-close"]`,
	firstLink: `${SVG} a:is([aria-label="Шаг 1: Go to teaching step"], [aria-label="Этап 1: работа команды: Go to teaching step"])`,
	marker: 'МаякНачала',
	transcript: '[data-session-find-root]', loading: '[data-testid="chat-route-loading"]',
	find: FIND, findInput: `${FIND} input[aria-label="Find in session"]`, findCount: '[data-testid="session-find-count"]',
	findClose: `${FIND} [aria-label="Close Find"]`, settings: SETTINGS,
	settingsOpen: '[data-testid="settings-entry"]', settingsClose: '[data-testid="settings-close"]',
	appearance: '[data-testid="settings-nav-appearance"]',
	agent: `${SETTINGS} [data-testid="settings-nav-agent"]`,
	panel: PANEL, sideInput: `${PANEL} [data-testid="side-thread-input"]`, sideOpen: '[aria-label="Open Side Chat"]',
	sideAction: '[data-testid="side-conversation-button"]', hide: `${PANEL} [aria-label="Hide right panel"]`,
	show: '[data-right-panel-reveal][aria-label="Show right panel"]',
	sideX: `${PANEL} [data-right-panel-tab-close]:is([aria-label="Close Side Chat"], [aria-label="Close side conversation"])`,
	sidebar: SIDEBAR, sidebarOpen: '[aria-label="Open sidebar"][aria-hidden="false"]',
	sidebarSearch: `${SIDEBAR} input[data-testid="session-search"]`,
	sidebarRows: `${SIDEBAR} [data-testid="session-list"] [data-session-id]`,
	sidebarClose: `${SIDEBAR} button[aria-label="Close sidebar"]`,
	home: `${SIDEBAR} a[href="/"][aria-label="Home"]`,
	knowledgeOpen: '[data-testid="open-chain-table"]', knowledge: KNOWLEDGE,
	knowledgeSearch: `${KNOWLEDGE} input[data-testid="chain-table-search"]`,
	knowledgeClose: `${KNOWLEDGE} [data-testid="chain-table-close"]`,
	editor: '[data-session-surface] [data-testid="composer"] [data-composer-editor][contenteditable="true"]',
};
const type = (type, extra) => ({ type, ...extra });
// The short fixture has four explanations but not necessarily a check
// linked to each one. The diagram itself is still the 15-node tree.
const planReady = (id = LONG) => type('plan', { nodes: 15, minLinks: id === SHORT ? 3 : 15, maxLinks: id === SHORT ? 4 : 15 });
const sidebarRow = id => `${S.sidebarRows}[data-session-id="${id}"]`;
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
	async load(id, immediate = false) {
		// Fresh document/app state for each cold history scenario; one fresh
		// Electron profile per invocation, ordinary caches within that run.
		await this.win.loadURL(`${this.config.url}/chat/${id}`);
		this.win.focus();
		this.wc.focus();
		await this.evaluate(`(${install.toString()})(${JSON.stringify(S)}, ${this.group === 'notes' ? createNotesCondition.toString() : 'null'})`);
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
		if (!immediate) await sleep(200);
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
	typeChar(char) {
		this.wc.sendInputEvent({ type: 'keyDown', keyCode: char.toUpperCase() });
		this.wc.sendInputEvent({ type: 'char', keyCode: char });
		this.wc.sendInputEvent({ type: 'keyUp', keyCode: char.toUpperCase() });
	}
	async arm(spec, timeout = this.config.timeout) {
		must(this.win.isFocused() && !this.win.isMinimized(), 'benchmark window lost focus');
		must(await this.call('arm', spec, timeout), 'no baseline animation frame');
	}
	record(name, result, context = {}) {
		this.samples++;
		if (!result.ok) this.failures++;
		this.emit({ type: 'sample', group: this.group, repetition: this.rep, name, windowDip: this.win.getContentSize(), ...context, ...result });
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
			if (spec.type === 'zoom') extra.mainFactor = this.wc.getZoomFactor();
			if (spec.type === 'zoom' && !(Math.abs(extra.mainFactor - spec.factor) < .001)) {
				row.ok = false;
				row.error = 'main-process zoom factor did not reach expected step';
			}
			if (spec.type === 'zoom') Object.assign(row, { factor: spec.factor,
				...(row.ok ? {} : { diagnosticGeometry: await this.call('geometry').catch(() => null) }) });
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
	async plan(id = LONG) {
		await this.load(id);
		const ready = planReady(id), context = { chatId: id };
		let previousX;
		await this.scope('plan.x.setup', async () => {
			must(await this.click('plan.open.cold', S.chip, ready, false, context), 'plan not ready');
			previousX = await this.target(S.x);
			await this.measure('plan.close.x', type('planClosed'), () => this.clickAt(previousX), context);
		}, context);
		await this.scope('plan.immediate.setup', async () => {
			must(previousX, 'no previous close-button coordinates');
			await this.recoverPlan();
			const chip = await this.target(S.chip);
			// Same main-process turn, no wait for React, layout, or a new hit test.
			await this.measure('plan.open_then_immediate_x', type('planClosed', { immediate: true }), start => {
				this.clickAt(chip);
				const closeDispatchMs = round(now() - start);
				this.clickAt(previousX);
				return { closeDispatchMs };
			}, context);
		}, context);
		await this.scope('plan.escape.setup', async () => {
			await this.recoverPlan();
			must(await this.click('plan.open.before_escape', S.chip, ready, false, context), 'plan not ready');
			await this.measure('plan.close.escape', type('planClosed'), () => this.key('Escape'), context);
		}, context);
		await this.scope('plan.jump.setup', async () => {
			await this.recoverPlan();
			must(await this.click('plan.open.before_jump', S.chip, ready, false, context), 'plan not ready');
			const hash = must(await this.call('link'), 'first teaching step link not found');
			await this.click('plan.jump.first_step', S.firstLink, type('jump', { hash }), false, context);
		}, context);
	}
	async visitPlan(context) {
		const prefix = `${this.group}.setup`;
		must(await this.click(`${prefix}.plan_open`, S.chip, planReady(), false, context), 'plan not ready');
		must(await this.click(`${prefix}.plan_close`, S.x, type('planClosed'), false, context), 'plan not closed');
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
	async search(warm = false, immediate = false) {
		await this.load(LONG, immediate);
		if (warm) await this.wait('check', [type('indexed')], 'index not ready', 6500);
		if (!await this.findOpen()) return;
		await this.query('find.unique.first_match', S.marker, 1, false);
		await this.query('find.common.first_match', 'поручение', 1112, true);
		await this.measure('find.wrap.last', type('findResult', { query: 'поручение', count: 1112, at: 1112, passage: 'Шаг 139', visible: true }), () => this.key('Enter', ['shift']));
		await this.measure('find.wrap.first', type('findResult', { query: 'поручение', count: 1112, at: 1, passage: S.marker, visible: true }), () => this.key('Enter'));
		await this.click('find.close.x', S.findClose, type('findClosed'));
	}
	async sidebarReady() {
		if (await this.check(type('sidebar'))) return;
		this.clickAt(await this.target(S.sidebarOpen));
		await this.wait('check', [type('sidebar')], 'sidebar did not open');
	}
	async sidebar() {
		for (const [from, to] of [[SHORT, LONG], [MID, LONG], [LONG, SHORT], [LONG, MID]]) {
			const context = { from, to };
			await this.scope('sidebar.setup', async () => {
				await this.load(from);
				await this.sidebarReady();
				await this.wait('check', [type('chat', { id: from, sidebar: true })], 'source sidebar row not active');
				await this.click(`sidebar.switch_to_${to.slice('chat_'.length)}`, sidebarRow(to),
					type('chat', { id: to, sidebar: true }), true, context);
			}, context);
		}
	}
	async sidebarSearch() {
		await this.load(LONG);
		await this.sidebarReady();
		const rowState = (query, ids, count) => type('sidebarSearch', { query, ids, count });
		const baseline = await this.wait('check', [rowState('', LESSONS)], 'unfiltered fixture rows not ready');
		this.clickAt(await this.target(S.sidebarSearch));
		await this.wait('check', [type('focused', { selector: S.sidebarSearch })], 'sidebar search not focused');
		if (!await this.measure('sidebar.search.filter', rowState('Тест short', [SHORT], 1), () => this.wc.insertText('Тест short'))) return;
		must(await this.call('selectText', S.sidebarSearch), 'could not select sidebar query');
		await this.measure('sidebar.search.clear', rowState('', LESSONS, baseline.rows), () => this.key('Backspace'));
	}
	async entry() {
		await this.load(LONG);
		await this.entryDraft();
	}
	async entryAfter(stage) {
		const context = { stage, chatId: LONG };
		await this.load(LONG);
		await this.visitHistory(context);
		await this.entryDraft(context);
	}
	async visitHistory(context) {
		if (context.stage === 'after_plan') return this.visitPlan(context);
		if (context.stage !== 'after_search') return;
		const prefix = `${this.group}.setup`;
		must(await this.findOpen(context), 'Find did not open');
		must(await this.query(`${prefix}.find_common`, 'поручение', 1112, false, context), 'Find did not reach the first match');
		must(await this.click(`${prefix}.find_close`, S.findClose, type('findClosed'), false, context), 'Find not closed');
	}
	async entryDraft(context) {
		const editor = text => type('editor', { text });
		this.clickAt(await this.target(S.editor));
		const clear = async () => {
			must(await this.call('selectText', S.editor), 'could not select composer draft');
			this.key('Backspace');
			await this.wait('check', [editor('')], 'composer did not clear');
		};
		await this.wait('check', [type('focused', { selector: S.editor })], 'composer not focused');
		if (!await this.check(editor(''))) await clear();
		try {
			await this.measure('entry.type', editor('a'), () => this.typeChar('a'), { ...context, input: 'electron-key-events', chars: 1 });
			await clear();
			await this.measure('entry.paste.2000', editor(ENTRY_TEXT), async () => {
				must(await this.call('paste', ENTRY_TEXT), 'composer did not accept paste event');
			},
				{ ...context, input: 'synthetic-clipboard-event', chars: ENTRY_TEXT.length });
			await clear();
			const prefix = ENTRY_TEXT.slice(0, -1);
			must(await this.call('paste', prefix), 'could not seed composer draft');
			await this.wait('check', [editor(prefix)], 'composer draft not seeded');
			await this.measure('entry.type.at_2000', editor(ENTRY_TEXT), () => this.typeChar('a'),
				{ ...context, input: 'electron-key-events', chars: 1, draftCharsBefore: prefix.length });
		} finally { await clear(); }
	}
	async settings(themes, stage = 'baseline') {
		await this.load(LONG);
		const context = { stage };
		await this.visitHistory(context);
		await this.sidebarReady();
		if (!await this.click('settings.open', S.settingsOpen, type('settings'), false, context)) return;
		try {
			if (!themes || !await this.click('settings.appearance', S.appearance, type('appearance'))) return;
			if (!this.config.isolated) await this.call('mockThemes', true);
			const initial = await this.call('previousTheme');
			for (const dark of initial.latte ? [true, false] : [false, true]) {
				const selector = `[data-testid="theme-card-${dark ? 'default' : 'catppuccin-latte'}"]`;
				const { background: oldBackground } = await this.call('previousTheme');
				await this.click(dark ? 'theme.dark' : 'theme.light', selector, type('theme', { selector, mode: dark ? 'dark' : 'light', oldBackground }), true, { ...context, persistence: this.config.isolated ? 'scratch' : 'mocked' });
				if (this.config.isolated) {
					const read = await this.evaluate(`fetch('/api/settings?view=appearance',{cache:'no-store'}).then(r=>r.json()).then(j=>j.appearance?.theme)`);
					must(read === (dark ? 'default' : 'catppuccin-latte'), 'saved theme mismatch');
				}
			}
		} finally {
			if (themes && !this.config.isolated) await this.call('mockThemes', false);
			await this.click('settings.close.x', S.settingsClose, type('settingsClosed'), false, context);
		}
	}
	async sidebarToggle() {
		await this.load(LONG);
		await this.sidebarReady();
		const state = open => type('sidebarLayout', { id: LONG, open });
		await this.wait('check', [state(true)], 'expanded sidebar layout not ready');
		if (!await this.click('sidebar.collapse', S.sidebarClose, state(false))) return;
		await this.click('sidebar.expand', S.sidebarOpen, state(true));
	}
	async wheelTranscript(stage, direction, intoGap = false) {
		const context = { chatId: LONG, stage };
		return this.scope('scroll.wheel.setup', async () => {
			const { point, top, delta, targetId } = await this.wait('wheelTarget', [LONG, direction, intoGap],
				intoGap ? 'no reachable virtual row from the Plan landing' : 'no usable transcript wheel target');
			const zoom = this.wc.getZoomFactor();
			const x = Math.round(point.x * zoom), y = Math.round(point.y * zoom);
			const spec = type('transcriptWheel', { id: LONG, top, delta, targetId });
			this.wc.sendInputEvent({ type: 'mouseMove', x, y });
			await this.measure(direction > 0 ? 'scroll.wheel.down' : 'scroll.wheel.up', spec, () => {
				// Electron's native wheel deltas have the opposite sign to DOM deltaY.
				this.wc.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: -Math.round(delta * zoom),
					hasPreciseScrollingDeltas: true, canScroll: true });
			}, { ...context, input: 'electron-wheel', deltaYCssPx: delta, targetRowId: targetId });
		}, context);
	}
	async scrollAudit() {
		await this.load(LONG);
		await this.scope('scroll.plan.setup', async () => {
			const context = { stage: 'plan_jump', chatId: LONG };
			must(await this.click('scroll.setup.plan_open', S.chip, planReady(), false, context), 'Plan not ready');
			const hash = must(await this.call('link'), 'first teaching step link not found');
			must(await this.click('scroll.setup.plan_jump', S.firstLink, type('jump', { hash }), false, context), 'Plan did not land on the first step');
			await this.wheelTranscript('after_plan_jump', 1, true);
		}, { chatId: LONG });
		await this.scope('scroll.return.setup', async () => {
			await this.recoverPlan();
			await this.sidebarReady();
			must(await this.click('scroll.setup.switch_to_short', sidebarRow(SHORT), type('chat', { id: SHORT, sidebar: true }), true,
				{ from: LONG, to: SHORT }), 'short lesson did not open');
			must(await this.click('scroll.return_to_long', sidebarRow(LONG), type('transcriptReady', { id: LONG }), true,
				{ from: SHORT, to: LONG }), 'returned lesson did not show real rows');
			await this.wheelTranscript('after_sidebar_return', -1);
		}, { chatId: LONG });
	}
	async settingsSections() {
		await this.load(LONG);
		await this.sidebarReady();
		if (!await this.click('settings.open', S.settingsOpen, type('settings'))) return;
		try {
			await this.click('settings.agent', S.agent, type('settingsSection', { section: 'agent', content: '[data-testid="group-models"]' }));
			if (!await this.click('settings.appearance', S.appearance, type('settingsSection', { section: 'appearance', content: '[data-testid="row-theme"]' }))) return;
			for (const font of ['font', 'interface-font']) {
				const trigger = `${SETTINGS} [data-testid="${font}-trigger"]`;
				const menu = `[data-testid="${font}-menu"]`;
				await this.click('settings.font_menu.open', trigger, type('fontMenu', { trigger, menu }), true, { font });
				if (await this.check(type('fontMenuClosed', { trigger, menu }))) continue;
				if (!await this.measure('settings.font_menu.close', type('fontMenuClosed', { trigger, menu }), () => this.key('Escape'), { font })) break;
			}
		} finally {
			await this.click('settings.close.x', S.settingsClose, type('settingsClosed'));
		}
	}
	async knowledgeTable() {
		await this.load(LONG);
		await this.sidebarReady();
		if (!await this.click('knowledge.setup.home', S.home, type('knowledgeHome'))) return;
		const rows = (query, ids) => type('knowledgeRows', { query, ids });
		if (!await this.click('knowledge.table.open', S.knowledgeOpen, rows('', LESSONS))) return;
		try {
			this.clickAt(await this.target(S.knowledgeSearch));
			await this.wait('check', [type('focused', { selector: S.knowledgeSearch })], 'knowledge search not focused');
			if (!await this.measure('knowledge.table.filter', rows('Тест short', [SHORT]), () => this.wc.insertText('Тест short'))) return;
			must(await this.call('selectText', S.knowledgeSearch), 'could not select knowledge query');
			await this.measure('knowledge.table.clear_filter', rows('', LESSONS), () => this.key('Backspace'));
		} finally {
			await this.click('knowledge.table.close', S.knowledgeClose, type('knowledgeHome'));
		}
	}
	async panelOpen(context) {
		if (await this.check(type('panelOpen'))) return true;
		if (await this.check(type('panelHidden'))) return this.click('panel.show', S.show, type('panelOpen'), false, context);
		const action = await this.call('hits', S.sideOpen) ? S.sideOpen : S.sideAction;
		return this.click('panel.open', action, type('panelOpen'), action === S.sideAction, context);
	}
	async closeRetainedPanel(context) {
		if (await this.check(type('panelClosed'))) return;
		const prefix = `${this.group}.setup`;
		if (await this.check(type('panelHidden'))) {
			must(await this.click(`${prefix}.panel_show`, S.show, type('panelOpen'), false, context), 'retained panel not shown');
		}
		must(await this.click(`${prefix}.panel_close`, S.sideX, type('panelClosed'), false, context), 'retained panel not closed');
	}
	async panel(stage = 'baseline') {
		await this.load(LONG);
		const context = { stage };
		await this.closeRetainedPanel(context);
		await this.visitHistory(context);
		if (!await this.panelOpen(context)) return;
		if (await this.click('panel.hide', S.hide, type('panelHidden'), false, context) &&
			!await this.click('panel.show', S.show, type('panelOpen'), false, context)) return;
		await this.click('panel.close.x', S.sideX, type('panelClosed'), false, context);
	}
	menu(label) {
		const view = this.Menu.getApplicationMenu()?.items.find(item => item.label === 'View');
		return must(view?.submenu?.items.find(item => item.label === label && item.enabled), 'zoom menu item missing');
	}
	zoomMenu(label) { this.menu(label).click({}, this.win, this.wc); }
	zoomDispatch(label, start) {
		this.zoomMenu(label);
		const mainFactor = this.wc.getZoomFactor();
		return { dispatchFactor: mainFactor, dispatchMs: round(now() - start) };
	}
	async zoomPair(base, withPanel, context) {
		for (const [label, factor] of [['Zoom In', 1.1], ['Zoom Out', 1]]) {
			await this.measure(`zoom.pair.${Math.round(factor * 100)}`, type('zoom', { base, factor, withPanel }),
				start => this.zoomDispatch(label, start), context);
		}
	}
	async zoom125(base, withPanel, context) {
		const factor = 1.25;
		this.zoomMenu('Zoom In');
		await this.wait('check', [type('zoom', { base, factor: 1.1, withPanel })], '110% before isolated 125% not ready');
		await this.measure('zoom.step.125', type('zoom', { base, factor, withPanel }),
			start => this.zoomDispatch('Zoom In', start), context);
	}
	async zoomBurst(base, withPanel, context, sequence = 'burst') {
		const all = [['Zoom In', 1.1], ['Zoom In', 1.25], ['Zoom Out', 1.1], ['Zoom Out', 1]];
		const ladder = sequence === 'double-in' ? all.slice(0, 2) : sequence === 'double-out' ? all.slice(2) : all;
		await this.arm(type('zoomBurst', { base, withPanel, factors: ladder.map(([, factor]) => factor) }));
		const steps = [], applied = [];
		// Observe the actual native setter, including queued updates. Never
		// reset the input stopwatch when the previous step finishes.
		const wc = this.wc, setZoom = wc.setZoomFactor;
		wc.setZoomFactor = function (factor) {
			setZoom.call(this, factor);
			applied.push({ at: now(), factor: this.getZoomFactor() });
		};
		try {
			for (const [label, factor] of ladder) {
				const previous = steps.at(-1);
				if (previous) await sleep(Math.max(0, Math.ceil(previous.start + 65 - now())));
				steps.push({ start: now(), factor });
				this.zoomMenu(label);
			}
			await sleep(500);
		} finally { wc.setZoomFactor = setZoom; }
		const run = await this.call('stop');
		for (const [i, step] of steps.entries()) {
			const zero = step.start - this.clock.offset, next = applied[i + 1];
			step.mainFactor = applied[i]?.factor;
			step.mainStepMs = round(applied[i]?.at - step.start);
			const boundary = next ? next.at - this.clock.offset : run.stop;
			const observations = run.observations.filter(o => o.frame >= Math.max(step.start, applied[i]?.at) - this.clock.offset && o.t < boundary);
			const css = o => o?.states[i].cssFactor;
			const geometry = o => o?.states[i].geometry;
			const verified = o => css(o) && geometry(o);
			const pair = observations.findIndex((o, j) => verified(o) && verified(observations[j + 1]));
			const ready = pair < 0 ? observations.find(verified) : observations[pair];
			const frame = pair < 0 ? undefined : observations[pair + 1];
			const mainOK = applied.length === ladder.length && applied[i]?.at >= step.start && Math.abs(step.mainFactor - step.factor) < .001;
			const ok = run.ok && run.visible && mainOK && !!frame;
			const last = observations.at(-1);
			this.record(`zoom.${sequence}.${i + 1}`, { ok, ...(!ok ? { error: run.reason ?? (!run.visible ? 'renderer not visible' :
				!mainOK ? 'main-process zoom factor did not reach expected step' : 'expected zoom geometry and next rAF not seen in step window'),
				lastObservedState: last?.g ?? null } : {}),
				factor: step.factor, mainFactor: step.mainFactor, mainStepMs: step.mainStepMs,
				intervalMs: i ? round(step.start - steps[i - 1].start) : null, clockUncertaintyMs: round(this.clock.uncertainty),
				conditionMs: round(ready?.t - zero), nextRafMs: round(frame?.frame - zero), state: ready?.g ?? null,
				milestonesMs: Object.fromEntries(['cssFactor', 'pixelRatio', 'viewport', 'panel', 'geometry'].map(key =>
					[key, round(observations.find(o => o.states[i][key])?.t - zero)])),
				...telemetry(run, zero, frame?.frame ?? boundary) }, context);
		}
	}
	async documentLoads() {
		// A fresh document reloads JS and hydrates React. It is not the
		// in-app sidebar path. Record separately, including navigation time.
		for (const id of LESSONS) await this.scope(`document.${id}`, async () => {
			const start = now();
			await this.win.loadURL(`${this.config.url}/chat/${id}`);
			const report = await this.evaluate(`(async () => {
				(${install.toString()})(${JSON.stringify(S)});
				const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
				const ready = () => !document.hidden && window.__lhPerf.check(${JSON.stringify(type('transcriptReady', { id }))});
				let at;
				for (;;) {
					if (ready()) {
						if (at != null) break;
						at = performance.now();
					} else at = undefined;
					await frame();
				}
				return { at, end: performance.now(), ttfbMs: performance.getEntriesByType('navigation')[0]?.responseStart,
					fcpMs: performance.getEntriesByName('first-contentful-paint')[0]?.startTime };
			})()`);
			const end = now();
			this.record(`document.${id}`, { ok: true, conditionMs: round(end - start - (report.end - report.at)),
				nextRafMs: round(end - start), ttfbMs: round(report.ttfbMs), fcpMs: round(report.fcpMs),
				includesIpcReturn: true, chatId: id });
		});
	}
	async zoom(id = LONG, doubles = false) {
		const stages = id === SHORT ? ['baseline'] : ['baseline', 'after_plan', 'after_search'];
		for (const stage of stages) for (const withPanel of [false, true]) {
			const context = { stage, withPanel, chatId: id };
			await this.scope('zoom.setup', async () => {
				this.zoomMenu('Actual Size');
				await this.load(id);
				await this.visitHistory(context);
				if (withPanel) must(await this.panelOpen(context), 'side panel not ready');
				else await this.closeRetainedPanel(context);
				const base = await this.call('geometry'), referenceWindowDip = this.win.getContentSize();
				const zoomContext = { ...context, referenceWindowDip, referenceGeometry: base };
				const reset = async () => {
					this.zoomMenu('Actual Size');
					await this.wait('check', [type('zoom', { base, factor: 1, withPanel })], '100% reference geometry not ready');
				};
				if (doubles) {
					await reset();
					await this.zoomBurst(base, withPanel, zoomContext, 'double-in');
					await this.wait('check', [type('zoom', { base, factor: 1.25, withPanel })], '125% reference geometry not ready');
					await this.zoomBurst(base, withPanel, zoomContext, 'double-out');
					return;
				}
				await this.scope('zoom.pair.setup', async () => {
					await reset();
					await this.zoomPair(base, withPanel, zoomContext);
				}, zoomContext);
				await this.scope('zoom.step.125.setup', async () => {
					await reset();
					await this.zoom125(base, withPanel, zoomContext);
				}, zoomContext);
				await this.scope('zoom.burst.setup', async () => {
					await reset();
					await this.zoomBurst(base, withPanel, zoomContext);
				}, zoomContext);
			}, context);
		}
		this.zoomMenu('Actual Size');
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
		// Only the privately spawned fixture server may persist a theme.
		const save = config.isolated && u.pathname === '/api/settings/appearance' && request.method === 'PUT';
		if (u.origin !== config.url || (!save && !allowsNotesRead(config, request) && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) ||
			(chat && ![LONG, MID, SHORT, 'new'].includes(chat))) return done({ cancel: true });
		if (request.resourceType === 'mainFrame' && u.pathname === '/') return done({ redirectURL: `${config.url}/chat/${LONG}` });
		done({ cancel: false });
	}));
	app.once('browser-window-created', (_event, win) => {
		win.setContentSize(...WINDOW_DIP);
		win.webContents.once('did-finish-load', async () => {
			win.show();
			try {
				must(app.getPath('userData') === dir('profile-dev') && app.getPath('sessionData') === dir('session'), 'not a scratch Electron profile');
				const driver = new Driver(win, Menu, config, emit);
				const scenarios = {
					notes: () => runNotes(driver, must),
					'themes-after-search': () => driver.settings(true, 'after_search'), 'panel-after-search': () => driver.panel('after_search'),
					'document-load': () => driver.documentLoads(), 'zoom-short': () => driver.zoom(SHORT), 'zoom-double': () => driver.zoom(LONG, true),
					plan: () => driver.plan(), 'plan-short': () => driver.plan(SHORT), 'plan-mid': () => driver.plan(MID),
					search: () => driver.search(), 'search-now': () => driver.search(false, true), 'search-warm': () => driver.search(true), zoom: () => driver.zoom(), entry: () => driver.entry(),
					settings: () => driver.settings(false), 'settings-after-plan': () => driver.settings(false, 'after_plan'),
					themes: () => driver.settings(true), 'themes-after-plan': () => driver.settings(true, 'after_plan'), panel: () => driver.panel(), 'panel-after-plan': () => driver.panel('after_plan'),
					sidebar: () => driver.sidebar(), 'sidebar-search': () => driver.sidebarSearch(),
					'scroll-audit': () => driver.scrollAudit(), 'sidebar-toggle': () => driver.sidebarToggle(),
					'settings-sections': () => driver.settingsSections(), 'entry-after-plan': () => driver.entryAfter('after_plan'),
					'entry-after-search': () => driver.entryAfter('after_search'), 'knowledge-table': () => driver.knowledgeTable(),
				};
				emit({ type: 'run', url: config.url, groups: config.groups, repetitions: config.repetitions, timeoutMs: config.timeout,
					platform: process.platform, electron: process.versions.electron, requestedWindowDip: WINDOW_DIP,
					windowDip: win.getContentSize(), outerWindowDip: win.getSize(), burstTargetIntervalMs: 65,
					timing: 'main dispatch to renderer condition and following rAF, not compositor presentation' });
				for (let i = 1; i <= config.repetitions; i++) for (const group of config.groups) {
					driver.group = group;
					driver.rep = i;
					await driver.scope(`${group}.setup`, scenarios[group]);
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
