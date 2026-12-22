#!/usr/bin/env node
// UI-only benchmark in Chromium or the real Electron dev shell. Next serves
// fixture documents and static assets only; renderer APIs are mocked or denied.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import electronHarness from './lib/perf-local-electron.cjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
const ORIGIN = 'http://127.0.0.1:3193';
const ACTIONS = ['quiz', 'stop', 'png', 'side-chat', 'send'];
const DESKTOP = { width: 948, height: 1033 };
const VIEWPORT = { width: 1180, height: 920, deviceScaleFactor: 1 };
// No direct fallback for background connections. The renderer allowlist
// further restricts the only reachable server to fixture GETs and assets.
const NETWORK_ARGS = [
	'--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=<-loopback>;127.0.0.1:3193',
	'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-quic',
	'--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-background-networking', '--disable-sync', '--disable-breakpad',
];
const S = {
	editor: '[data-testid="composer"] [contenteditable="true"]',
	send: '[data-testid="composer"] button[aria-label="Send"]',
	stop: '[data-testid="composer"] button[aria-label="Stop"]',
	dock: '[data-testid="question-dock"]',
	reveal: ':is([data-testid="teach-check-reveal"], [data-testid="question-dock-bar"])',
	option: '[data-testid="question-dock"] button[role="radio"][data-kbdrow="0"]',
	thinking: '[data-testid="question-dock"] [data-testid="thinking-field"] [contenteditable="true"]',
	submit: '[data-testid="question-dock"] button[aria-label="Submit answer"]',
	answered: '[data-testid="answered-card"]',
	png: '[data-testid="pending-images"] img',
	sideOpen: 'button[aria-label="Open Side Chat"]',
	sideInput: '[data-right-panel] [data-testid="side-thread-input"]',
	sideSend: '[data-right-panel] button[aria-label="Send side question"]',
	sideUser: '[data-right-panel] [data-testid="side-learner-message"]',
	sideReply: '[data-right-panel] [data-testid="side-helper-message"]',
	user: '[data-testid="user-message"]',
	transcript: '[data-session-surface] [data-session-find-root]',
};
const SEND_TEXT = 'Synthetic local benchmark send.';
const QUIZ_TEXT = 'Which option starts a synthetic task?';
const QUIZ_THINKING = 'Synthetic reasoning for the quiz.';
const REPLY_TEXT = 'Synthetic local benchmark reply.';
const SIDE_TEXT = 'Synthetic local side question.';
const SIDE_REPLY = 'Synthetic local side answer.';
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (id, content, stopReason = 'stop') => ({ id, role: 'assistant', content, api: 'openai-completions', provider: 'custom', model: 'test', usage, stopReason, timestamp: Date.now() });
const text = text => ({ type: 'text', text });

// Runs before the app in each fresh page. The fallback stays network-denied
// for every API via CDP below; none of these mock actions is ever forwarded.
function install({ seed, action, sendText, quizThinking, sideText, sideReply, reply, timeout }) {
	if (window !== window.top || location.pathname !== `/chat/${seed.id}`) return;
	const api = `/api/chats/${seed.id}`;
	const sideApi = `${api}/side-chats`;
	const originalFetch = window.fetch.bind(window);
	const posts = { submit: 0, abort: 0, stream: 0, side: 0 };
	const messages = [...seed.messages];
	const encoder = new TextEncoder();
	const sse = (...events) => encoder.encode(events.map(event => `data: ${event === '[DONE]' ? event : JSON.stringify(event)}\n\n`).join(''));
	let busy = false, finishStream, releaseSubmission, sideThread, sidePending = false, sideRequestId;
	let fault = null, hydrated = false;
	const finish = () => { busy = false; finishStream?.(); };
	const json = (body, status = 200) => Response.json(body, { status });
	const parsed = async (resource, options) => {
		try {
			return typeof options?.body === 'string' ? JSON.parse(options.body) : resource instanceof Request ? await resource.clone().json() : null;
		} catch { return null; }
	};
	const fail = label => { fault ??= label; return json({ error: label }, 400); };
	const sideDone = thread => new Response(`${JSON.stringify({ type: 'done', thread })}\n`, { headers: { 'Content-Type': 'application/x-ndjson' } });
	window.fetch = async (resource, options) => {
		const url = new URL(resource instanceof Request ? resource.url : resource, location.href);
		if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return originalFetch(resource, options);
		const method = (options?.method ?? (resource instanceof Request ? resource.method : 'GET')).toUpperCase();
		const { pathname: p, searchParams } = url;
		if (method === 'POST' && p === sideApi) {
			posts.side++;
			const body = await parsed(resource, options);
			if (action !== 'side-chat' || posts.side !== 1 || body?.text !== sideText || !Array.isArray(body.quotes) || body.quotes.length ||
				body.threadId !== undefined || body.retry !== undefined || body.quoteCitations !== undefined || body.anchor?.messageId !== 'perf_lesson' ||
				body.anchor.partId !== 'perf_lesson-t0' || body.anchor.blockIndex !== 0 || !/^ask_[0-9a-f]{32}$/.test(body.requestId)) {
				return fail('Unexpected Side Chat POST payload/count');
			}
			sideRequestId = body.requestId;
			sidePending = true;
			// Prove the learner message rendered before any server acceptance.
			await new Promise(resolve => { releaseSubmission = resolve; });
			const at = new Date().toISOString();
			sideThread = { id: 'side_perf_lesson', anchor: body.anchor, open: true, createdAt: at, messages: [
				{ id: body.requestId, role: 'user', text: sideText, at }, { id: 'perf_side_reply', role: 'assistant', text: sideReply, at, requestId: body.requestId },
			] };
			sidePending = false;
			return sideDone(sideThread);
		}
		if (method === 'POST' && p === '/api/chat') {
			posts.submit++;
			const body = await parsed(resource, options);
			const input = body?.input;
			const selected = input?.answer?.answers?.[0];
			if (body?.chatId !== seed.id || posts.submit !== 1) return fail('Unexpected submit target/count');
			if (action === 'quiz' && input?.type === 'answer' && input.toolCallId === 'perf_quiz' && input.answer?.answers?.length === 1 &&
				input.answer.thinking === quizThinking && selected?.index === 1 && ['start', 'skip'].includes(selected.value) &&
				selected.label === (selected.value === 'start' ? 'Start it' : 'Skip it') && input.answer.correct === (selected.value === 'start')) {
				messages.push({ id: 'perf_result', role: 'toolResult', toolName: 'quiz', toolCallId: 'perf_quiz', isError: false,
					timestamp: Date.now(), content: [{ type: 'text', text: 'Synthetic answer' }], details: input.answer });
			} else if (['send', 'stop'].includes(action) && input?.type === 'text' && input.text === sendText && !input.images?.length) {
				messages.push({ id: 'perf_input', role: 'user', content: sendText, timestamp: Date.now() });
			} else return fail('Unexpected submit payload');
			busy = true;
			// Hold the ack until the optimistic UI has been measured, so the
			// canonical replay cannot accidentally satisfy the timed assertion.
			if (action !== 'stop') await new Promise(resolve => { releaseSubmission = resolve; });
			return json({ ok: true });
		}
		if (method === 'POST' && p === '/api/activity/abort') {
			posts.abort++;
			const body = await parsed(resource, options);
			if (action !== 'stop' || body?.kind !== 'turn' || body.id !== seed.id || !busy || posts.abort !== 1) return fail('Unexpected abort payload/state');
			messages.push({ ...reply, stopReason: 'aborted' });
			finish();
			return json({ ok: true });
		}
		if (method !== 'GET') return fail(`Unexpected browser API method: ${method}`);
		if (p === `${api}/stream`) {
			posts.stream++;
			const response = body => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
			if (!busy) return response(sse({ type: 'turn-settled' }, '[DONE]'));
			if (action !== 'stop') {
				messages.push(reply);
				finish();
				return response(sse({ type: 'message_start', message: { ...reply, content: [] } }, { type: 'message_end', message: reply }, '[DONE]'));
			}
			return response(new ReadableStream({
				start(controller) {
					controller.enqueue(sse({ type: 'message_start', message: { ...reply, content: [] } }, { type: 'message_update', message: reply }));
					finishStream = () => { controller.enqueue(sse('[DONE]')); controller.close(); };
				},
				cancel() { finishStream = undefined; },
			}));
		}
		if (p === api) {
			const view = searchParams.get('view');
			if (view === 'settings') return json({});
			if (view === 'meta') return json({ messageCount: messages.length, lastMessageId: messages.at(-1)?.id, turnInFlight: busy, compacting: false });
			return json({ ...seed, messages, turnInFlight: busy, truncated: false, totalMessages: messages.length, omittedViewGroups: 0 });
		}
		if (p === sideApi) { hydrated = true; return json({ threads: sideThread ? [sideThread] : [], answering: {} }); }
		if (sideThread && p === `${sideApi}/${sideThread.id}`) return sideDone(sideThread);
		if (p === '/api/chats') return json([]);
		if (p === '/api/activity') return json({ jobs: [], pluginWorkers: [], extractions: [] });
		// Unknown reads are denied, not forwarded (providers, settings, plugins, etc.).
		return json({ error: 'Not part of this fixture' }, 404);
	};

	function shown(selector, content, image) {
		return [...document.querySelectorAll(selector)].some(el => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
			el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 &&
			(!content || (el.value ?? el.textContent).includes(content)) &&
			(!image || el.complete && el.naturalWidth === image));
	}
	let sample;
	window.__localPerf = {
		shown, state: () => ({ ...posts, fault, hydrated, busy, sidePending, sideRequestId }),
		release: () => {
			if (!releaseSubmission) throw new Error('No held acknowledgement');
			const release = releaseSubmission; releaseSubmission = undefined; release();
		},
		arm({ trigger, event, end, content, image, absent }) {
			const reached = () => !document.hidden && shown(end, content, image) && (!absent || !shown(absent));
			if (reached()) throw new Error('Endpoint already present before input');
			let resolve;
			sample = new Promise(done => { resolve = done; });
			let frame;
			const finish = result => { clearTimeout(timer); removeEventListener(event, start, true); cancelAnimationFrame(frame); resolve(result); };
			const timer = setTimeout(() => finish(null), timeout);
			function start(e) {
				if (!(e.target instanceof Element) || !e.target.closest(trigger) || (event !== 'paste' && !e.isTrusted)) return;
				removeEventListener(event, start, true);
				if (document.hidden) return finish(null);
				const t0 = e.timeStamp;
				let domMs;
				function tick() {
					if (document.hidden) return finish(null);
					if (!reached()) domMs = undefined;
					else if (domMs !== undefined) return finish({ domMs, nextFrameMs: performance.now() - t0 });
					else domMs = performance.now() - t0;
					frame = requestAnimationFrame(tick);
				}
				frame = requestAnimationFrame(tick);
			}
			addEventListener(event, start, true);
		},
		result: () => sample,
	};
}

async function runCase(openPage, seed, action, timeout) {
	const fixtureURL = `${ORIGIN}/chat/${seed.id}`;
	const { page, close, arm, electron } = await openPage(fixtureURL);
	try {
		page.setDefaultTimeout(timeout);
		await page.setBypassServiceWorker(true);
		let failedInterception = false, escapedMutation = false;
		page.on('request', request => {
			const url = new URL(request.url());
			const navigation = request.isNavigationRequest();
			const get = request.method() === 'GET';
			const allowed = get && (navigation ? request.frame() === page.mainFrame() && url.href === fixtureURL :
				(url.origin === ORIGIN && url.pathname.startsWith('/_next/static/')) || ['blob:', 'data:'].includes(url.protocol));
			if (!get) escapedMutation = true; // even a successfully blocked write is a failed mock contract
			const decision = allowed ? request.continue() : request.abort('blockedbyclient');
			void decision.catch(() => { if (!page.isClosed()) failedInterception = true; });
		});
		await page.setRequestInterception(true);
		await page.evaluateOnNewDocument(install, { seed, action, sendText: SEND_TEXT, quizThinking: QUIZ_THINKING,
			sideText: SIDE_TEXT, sideReply: SIDE_REPLY, reply: assistant('perf_reply', [text(REPLY_TEXT)]), timeout });
		await arm?.(); // Electron blocks all renderer requests until instrumentation is ready.
		assert.equal((await page.goto(fixtureURL, { waitUntil: 'domcontentloaded', timeout: Math.max(timeout, 45_000) }))?.status(), 200, 'Fixture route did not return HTTP 200');
		assert.equal(page.url(), fixtureURL, 'Unexpected fixture navigation');
		assert.equal(await page.evaluate(() => typeof window.lh?.getZoom === 'function'), !!electron, 'Unexpected Electron preload state');
		if (electron) await page.bringToFront();
		await page.waitForFunction(() => window.__localPerf?.state().hydrated);
		await page.waitForFunction(id => document.fonts.status === 'loaded' &&
			document.querySelector(`[data-chat-ready="true"][data-chat-id="${id}"]`) && !document.hidden, {}, seed.id);
		if (electron) await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, { timeout }, DESKTOP);
		const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, deviceScaleFactor: devicePixelRatio }));
		const visible = selector => page.waitForSelector(selector, { visible: true });
		const state = () => page.evaluate(() => window.__localPerf.state());
		const checks = [];
		async function measure(name, trigger, end, options = {}, perform = () => page.click(trigger)) {
			await page.evaluate(spec => window.__localPerf.arm(spec), { trigger, end, event: 'click', ...options });
			await perform();
			const result = await page.evaluate(() => window.__localPerf.result());
			assert.ok(result, `${name}: timed endpoint not reached`);
			checks.push({ name, domMs: +result.domMs.toFixed(2), nextFrameMs: +result.nextFrameMs.toFixed(2) });
		}
		async function prepareSend() {
			await visible(S.editor);
			await page.focus(S.editor);
			await page.keyboard.type(SEND_TEXT);
			await visible(`${S.send}:enabled`);
		}
		if (action === 'quiz') {
			await page.waitForFunction((reveal, option) => window.__localPerf.shown(reveal) || window.__localPerf.shown(option), {}, S.reveal, S.option);
			if (await page.evaluate(s => window.__localPerf.shown(s), S.reveal)) await measure('open-quiz', S.reveal, S.option);
			await measure('select-option', S.option, `${S.option}[aria-checked="true"]`);
			await visible(S.thinking);
			await page.focus(S.thinking);
			await measure('enter-quiz-thinking', S.thinking, S.thinking, { event: 'input', content: QUIZ_THINKING },
				() => page.keyboard.sendCharacter(QUIZ_THINKING));
			await visible(`${S.submit}:enabled`);
			await measure('answer-to-graded-card', S.submit, `${S.answered}:has([data-slot="status-badge"]):has([data-testid="your-thinking"])`,
				{ content: QUIZ_TEXT, absent: S.dock });
		} else if (action === 'stop') {
			await prepareSend();
			await page.click(S.send);
			await page.waitForFunction((s, t) => window.__localPerf.state().stream === 1 && window.__localPerf.shown(s, t), {}, S.transcript, REPLY_TEXT);
			await visible(`${S.stop}:enabled`);
			await measure('stop-to-idle-composer', S.stop, S.send, { absent: S.stop });
		} else if (action === 'png') {
			await visible(S.editor);
			await page.focus(S.editor);
			const pngBytes = await page.evaluate(async () => {
				const canvas = document.createElement('canvas');
				canvas.width = 1280; canvas.height = 720;
				const ctx = canvas.getContext('2d');
				ctx.fillStyle = '#147ca4'; ctx.fillRect(0, 0, 1280, 720);
				ctx.fillStyle = '#fff'; ctx.fillRect(100, 100, 600, 400);
				const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
				if (!blob) throw new Error('Could not generate the synthetic PNG');
				const transfer = new DataTransfer();
				transfer.items.add(new File([blob], 'perf-local.png', { type: 'image/png' }));
				window.__perfPNG = transfer;
				return blob.size;
			});
			await measure('paste-png-to-decoded-thumbnail', S.editor, S.png, { event: 'paste', image: 1280 },
				() => page.$eval(S.editor, editor => { editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: window.__perfPNG })); }));
			checks.at(-1).pngBytes = pngBytes;
		} else if (action === 'side-chat') {
			await visible(`${S.sideOpen}:enabled`);
			await measure('open-side-chat-to-editor', S.sideOpen, S.sideInput);
			await page.focus(S.sideInput);
			await page.keyboard.type(SIDE_TEXT);
			await visible(`${S.sideSend}:enabled`);
			await measure('send-side-chat-to-optimistic-message', S.sideSend, S.sideUser, { content: SIDE_TEXT });
			await page.waitForFunction((s, t) => {
				const { side, sidePending, sideRequestId } = window.__localPerf.state();
				return side === 1 && sidePending && window.__localPerf.shown(`${s}[data-side-message-id="${sideRequestId}"]`, t);
			}, {}, S.sideUser, SIDE_TEXT);
			await page.evaluate(() => window.__localPerf.release());
			await page.waitForFunction((u, q, a, r) => {
				const { sidePending, sideRequestId } = window.__localPerf.state();
				return !sidePending && window.__localPerf.shown(`${u}[data-side-message-id="${sideRequestId}"]`, q) && window.__localPerf.shown(a, r);
			}, {}, S.sideUser, SIDE_TEXT, S.sideReply, SIDE_REPLY);
			await visible(S.sideSend);
		} else {
			await prepareSend();
			await measure('send-to-optimistic-message', S.send, S.user, { content: SEND_TEXT });
		}
		if (action === 'send' || action === 'quiz') {
			await page.waitForFunction(() => window.__localPerf.state().submit === 1 && window.__localPerf.state().busy);
			await page.evaluate(() => window.__localPerf.release());
			await page.waitForFunction((s, t) => window.__localPerf.shown(s, t) && !window.__localPerf.state().busy, {}, S.transcript, REPLY_TEXT);
			await visible(S.send);
		}
		if (action === 'stop') await page.waitForFunction(() => window.__localPerf.state().abort === 1 && !window.__localPerf.state().busy);
		const { submit, abort, stream, side, fault } = await state();
		assert.equal(fault, null);
		assert.equal(failedInterception, false, 'Request interception failed');
		assert.equal(escapedMutation, false, 'An unexpected write reached the CDP network guard');
		assert.deepEqual([submit, abort, stream, side], action === 'stop' ? [1, 1, 1, 0] : ['quiz', 'send'].includes(action) ? [1, 0, 1, 0] : [0, 0, 0, Number(action === 'side-chat')]);
		return { timings: checks, viewport, ...(electron ? { electron } : {}) };
	} finally { await close(); }
}

async function main() {
	const { values } = parseArgs({ options: { help: { type: 'boolean' }, isolated: { type: 'boolean' }, browser: { type: 'string' },
		only: { type: 'string' }, repetitions: { type: 'string' }, 'timeout-ms': { type: 'string' } } });
	if (values.help) {
		console.log(`node scripts/perf-local-actions.mjs --isolated [--browser chromium|electron] [--only ${ACTIONS.join(',')}] [--repetitions 3] [--timeout-ms 12000]
Requires an existing keyless, egress-blocked Next at ${ORIGIN} with worktree node_modules/.perf/data seeded by scripts/perf-fixture.mjs.
Chromium (default): local macOS arm64 headless shell. Electron: installed worktree binary, visible native window and a fresh scratch profile per case.
JSONL to stdout. Timing is input-to-DOM and following requestAnimationFrame, not display presentation. POSTs and replies are synthetic; PNG uses a synthetic paste event, not the OS clipboard.`);
		return;
	}
	assert.ok(values.isolated, 'Use --isolated only with a keyless, egress-blocked fixture server (see --help)');
	const engine = values.browser ?? 'chromium';
	assert.ok(['chromium', 'electron'].includes(engine), 'Invalid --browser (chromium or electron)');
	const actions = values.only ? [...new Set(values.only.split(','))] : ACTIONS;
	assert.ok(actions.every(action => ACTIONS.includes(action)), 'Unknown action in --only');
	const repetitions = Number(values.repetitions ?? 3), timeout = Number(values['timeout-ms'] ?? 12_000);
	assert.ok(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 30, 'Invalid --repetitions (1–30)');
	assert.ok(Number.isInteger(timeout) && timeout >= 1000 && timeout <= 60000, 'Invalid --timeout-ms (1000–60000)');
	assert.equal(path.basename(path.dirname(ROOT)), '.worktrees', 'Run only in an isolated worktree');
	const perf = path.join(ROOT, 'node_modules/.perf'), chats = path.join(perf, 'data/chats');
	const source = path.join(chats, 'chat_short.json');
	for (const target of [perf, chats, source]) assert.equal(await realpath(target), target, 'Fixture path is redirected');
	const fixture = JSON.parse(await readFile(source, 'utf8'));
	assert.ok(fixture.id === 'chat_short' && fixture.title === 'Тест short' && fixture.messages?.[0]?.content === 'Объясни работу очереди', 'Expected the synthetic chat from perf-fixture.mjs');
	const lesson = fixture.messages.at(-1)?.content?.[0]?.text;
	assert.ok(lesson?.startsWith('### Шаг 4\n\nРассмотрим, как команда выполняет отдельный шаг.'), 'Unexpected short fixture lesson');
	const at = new Date().toISOString();
	const base = { title: 'Synthetic local actions', kind: 'teach', createdAt: at, updatedAt: at, messages: [
		{ id: 'perf_question', role: 'user', content: 'Explain a synthetic queue.', timestamp: Date.now() }, assistant('perf_lesson', [text(lesson)]),
	] };
	const quiz = assistant('perf_quiz_source', [{ type: 'toolCall', id: 'perf_quiz', name: 'quiz', arguments: {
		question: QUIZ_TEXT, type: 'check', options: [{ label: 'Start it', value: 'start' }, { label: 'Skip it', value: 'skip' }], correctAnswer: 'start', explanation: 'A synthetic explanation.',
	} }], 'toolUse');
	const suffix = randomUUID().replaceAll('-', '');
	const seeds = {
		plain: { ...base, id: `chat_local_actions_${suffix}` },
		quiz: { ...base, id: `chat_local_quiz_${suffix}`, messages: [...base.messages, quiz] },
	};
	const scratch = await mkdtemp(path.join(perf, 'local-actions-'));
	const owned = [];
	let browser;
	const lifetime = new AbortController();
	const stop = () => { lifetime.abort(new Error('Interrupted')); void browser?.close().catch(() => {}); };
	process.once('SIGINT', stop);
	process.once('SIGTERM', stop);
	try {
		const dir = name => path.join(scratch, name);
		for (const seed of Object.values(seeds)) {
			const file = path.join(chats, `${seed.id}.json`);
			await writeFile(file, JSON.stringify(seed), { flag: 'wx', mode: 0o600 });
			owned.push(file);
		}
		let openPage;
		if (engine === 'electron') {
			openPage = async fixtureURL => {
				const profileRoot = await mkdtemp(dir('electron-'));
				return electronHarness.launchElectron({ puppeteer, scratch: profileRoot, fixtureURL, viewport: DESKTOP,
					timeout, networkArgs: NETWORK_ARGS, signal: lifetime.signal });
			};
		} else {
			assert.ok(process.env.HOME, 'HOME is required to locate local Chromium');
			for (const name of ['profile', 'home', 'tmp', 'cache']) await mkdir(dir(name), { mode: 0o700 });
			const executablePath = path.join(process.env.HOME, 'Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell');
			lifetime.signal.throwIfAborted();
			browser = await puppeteer.launch({ executablePath, headless: 'shell', pipe: true, userDataDir: dir('profile'), defaultViewport: VIEWPORT,
				handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
				env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir('home'), CFFIXED_USER_HOME: dir('home'), TMPDIR: dir('tmp'), XDG_CACHE_HOME: dir('cache'), XDG_CONFIG_HOME: dir('home') },
				args: [...NETWORK_ARGS, `--disk-cache-dir=${dir('cache')}`, `--crash-dumps-dir=${dir('tmp')}`],
			});
			openPage = async () => {
				const context = await browser.createBrowserContext({ downloadBehavior: { policy: 'deny' } });
				try { return { page: await context.newPage(), close: () => context.close() }; }
				catch (error) { await context.close(); throw error; }
			};
		}
		const emit = record => console.log(JSON.stringify({ browser: engine, ...record }));
		let failed = 0;
		for (let run = 1; run <= repetitions && !lifetime.signal.aborted; run++) {
			for (const action of actions) {
				if (lifetime.signal.aborted) break;
				try {
					const result = await runCase(openPage, action === 'quiz' ? seeds.quiz : seeds.plain, action, timeout);
					emit({ action, run, ok: true, ...result });
				} catch (error) {
					failed++;
					emit({ action, run, ok: false, error: error.message });
				}
			}
		}
		const viewport = engine === 'electron' ? { requestedWindowDip: [DESKTOP.width, DESKTOP.height] } : { viewport: VIEWPORT };
		emit({ type: 'summary', ...viewport, repetitions, actions, failed, interrupted: lifetime.signal.aborted });
		if (failed || lifetime.signal.aborted) process.exitCode = 1;
	} finally {
		try { await browser?.close(); }
		finally {
			try { await Promise.all([...owned, scratch].map(file => rm(file, { recursive: file === scratch, force: true, maxRetries: 3 }))); }
			finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
		}
	}
}

main().catch(error => { console.error(`perf-local-actions: ${error.message}`); process.exitCode = 1; });
