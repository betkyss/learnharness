'use strict';

// Node-side launcher and Electron-side entrypoint. This loads the real desktop
// main and preload, but never boots the packaged backend or uses an existing app.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { constants, realpathSync } = require('node:fs');
const { access, mkdir, readFile, realpath } = require('node:fs/promises');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '../..');
const PROFILE_DIRS = ['profile', 'profile-dev', 'session', 'home', 'tmp', 'cache', 'data', 'crashes'];
const ORIGIN = 'http://127.0.0.1:3193';

async function installedElectron() {
	// require('electron') from Node can download a missing binary. Resolve only
	// the installed distribution in this worktree; don't take env overrides.
	const dist = path.join(ROOT, 'node_modules/electron/dist');
	const entry = (await readFile(path.join(dist, '../path.txt'), 'utf8')).trim();
	const executable = await realpath(path.resolve(dist, entry));
	assert.ok(executable.startsWith(dist + path.sep), 'Electron executable is outside the worktree distribution');
	await access(executable, constants.X_OK);
	return executable;
}

async function launchElectron({ puppeteer, scratch, fixtureURL, viewport, timeout, networkArgs, signal }) {
	const dir = name => path.join(scratch, name);
	for (const name of PROFILE_DIRS) await mkdir(dir(name), { mode: 0o700 });
	const executable = await installedElectron();
	const pass = ['PATH', 'SystemRoot', 'WINDIR', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY', 'LANG', 'LC_ALL'];
	const env = Object.fromEntries(pass.filter(key => process.env[key]).map(key => [key, process.env[key]]));
	signal.throwIfAborted();
	const child = spawn(executable, [__filename, ...networkArgs, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
		`--user-data-dir=${dir('profile-dev')}`, `--disk-cache-dir=${dir('cache')}`, `--crash-dumps-dir=${dir('crashes')}`], {
		cwd: ROOT, shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
		env: { ...env, HOME: dir('home'), CFFIXED_USER_HOME: dir('home'), USERPROFILE: dir('home'), APPDATA: dir('home'), LOCALAPPDATA: dir('home'),
			TMPDIR: dir('tmp'), TMP: dir('tmp'), TEMP: dir('tmp'), XDG_CONFIG_HOME: dir('home'), XDG_CACHE_HOME: dir('cache'), XDG_DATA_HOME: dir('data'),
			LH_DEV_URL: ORIGIN, LH_DATA_DIR: dir('data'), LH_PERF_LOCAL_ELECTRON: JSON.stringify({ scratch, fixtureURL, viewport }) },
	});
	let browser, closing, spawnError;
	child.on('error', error => { spawnError ??= error; });
	const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
	const running = () => child.pid && child.exitCode === null && child.signalCode === null;
	function close() {
		return closing ??= (async () => {
			signal.removeEventListener('abort', onAbort);
			try { browser?.disconnect(); } finally {
				const terminate = setTimeout(() => { if (running()) child.kill('SIGTERM'); }, 1500);
				const kill = setTimeout(() => { if (running()) child.kill('SIGKILL'); }, 3000);
				try {
					if (child.connected) child.send({ type: 'close' }, () => {});
					await closed;
				} finally { clearTimeout(terminate); clearTimeout(kill); }
			}
		})();
	}
	function onAbort() { void close().catch(() => {}); }
	signal.addEventListener('abort', onAbort, { once: true });
	let stderr = '', endpoint;
	child.stderr.setEncoding('utf8');
	const endpointReady = new Promise(resolve => child.stderr.on('data', chunk => {
		stderr = (stderr + chunk).slice(-4096);
		// Use only the endpoint emitted by this child, not a fixed port or a
		// system-wide search. The port is chosen when Chromium binds it.
		endpoint ??= stderr.match(/(?:^|\n)DevTools listening on (ws:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/devtools\/browser\/[a-f0-9-]+)\r?\n/)?.[1];
		if (endpoint) resolve(endpoint);
	}));
	let workerError;
	const messages = new Map();
	const listeners = new Map();
	child.on('message', message => {
		if (message?.type === 'fatal') workerError = message.error;
		messages.set(message?.type, message);
		listeners.get(message?.type)?.(message);
	});
	const messageOf = type => messages.has(type) ? Promise.resolve(messages.get(type)) : new Promise(resolve => listeners.set(type, resolve));
	async function whileRunning(promise, deadline, label) {
		let onStop;
		try {
			return await Promise.race([promise,
				closed.then(({ code, signal }) => { throw spawnError ?? new Error(workerError ?? `Electron exited (${signal ?? code})`); }),
				new Promise((_, reject) => {
					onStop = () => reject(new Error(`${label}: ${deadline.reason.message}`));
					if (deadline.aborted) onStop();
					else deadline.addEventListener('abort', onStop, { once: true });
				}),
			]);
		} finally { if (onStop) deadline.removeEventListener('abort', onStop); }
	}
	const startup = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
	try {
		const [ws, ready] = await whileRunning(Promise.all([endpointReady, messageOf('ready')]), startup, 'Electron startup');
		assert.equal(ready.pid, child.pid, 'Electron child PID mismatch');
		assert.equal(ready.profile, dir('profile-dev'), 'Electron userData is not the scratch profile');
		assert.equal(ready.sessionData, dir('session'), 'Electron session data is not isolated');
		assert.match(ready.electron, /^\d+\.\d+\.\d+/);
		const connection = puppeteer.connect({ browserWSEndpoint: ws, defaultViewport: null, protocolTimeout: Math.max(50_000, timeout + 5000) });
		// Also dispose a connection that completes just after cancellation.
		void connection.then(value => { if (closing) value.disconnect(); }, () => {});
		browser = await whileRunning(connection, startup, 'Electron CDP connect');
		const target = await browser.waitForTarget(async candidate => {
			if (candidate.type() !== 'page') return false;
			const cdp = await candidate.createCDPSession();
			try { return (await cdp.send('Target.getTargetInfo')).targetInfo.targetId === ready.targetId; }
			finally { await cdp.detach(); }
		}, { signal: startup });
		const page = await whileRunning(target.page(), startup, 'Electron CDP page');
		assert.ok(page, 'No page for the owned Electron BrowserWindow');
		return { page, close, electron: ready.electron, async arm() {
			signal.throwIfAborted();
			child.send({ type: 'arm' }, () => {});
			await whileRunning(messageOf('armed'), AbortSignal.any([signal, AbortSignal.timeout(timeout)]), 'Electron network guard');
		} };
	} catch (error) {
		await close();
		throw error;
	}
}

function worker() {
	const { app, session, shell } = require('electron');
	assert.ok(process.defaultApp && !app.isPackaged && process.connected && process.send, 'Expected an owned, unpackaged Electron child');
	const { scratch, fixtureURL, viewport } = JSON.parse(process.env.LH_PERF_LOCAL_ELECTRON);
	assert.match(path.relative(path.join(ROOT, 'node_modules/.perf'), scratch), /^local-actions-[a-zA-Z0-9]+[\\/]electron-[a-zA-Z0-9]+$/);
	assert.equal(scratch, realpathSync(scratch), 'Electron scratch is redirected');
	assert.match(fixtureURL, /^http:\/\/127\.0\.0\.1:3193\/chat\/chat_local_(?:quiz|actions)_[0-9a-f]{32}$/);
	assert.equal(process.env.LH_DEV_URL, ORIGIN);
	const dir = name => path.join(scratch, name);
	assert.equal(process.env.LH_DATA_DIR, dir('data'));
	for (const name of PROFILE_DIRS) assert.equal(realpathSync(dir(name)), dir(name));
	for (const [key, name] of Object.entries({ home: 'home', appData: 'home', userData: 'profile', sessionData: 'session', temp: 'tmp', crashDumps: 'crashes' })) {
		app.setPath(key, dir(name));
	}
	let owned, armed = false, guarded = false, rootBlocked = false;
	// Skip the dev-shell HTTP readiness probe of /. CDP checks the real fixture
	// response instead; the initial renderer load of / is canceled as well.
	require('../../electron/dev-server-readiness.cjs').waitForDevServer = async url => {
		assert.equal(url, ORIGIN);
		assert.ok(guarded, 'Network guard is not active');
		assert.equal(app.getPath('userData'), dir('profile-dev'));
	};
	globalThis.fetch = async () => { throw new Error('Main-process fetch disabled for the local probe'); };
	shell.openExternal = async () => {};
	shell.openPath = async () => 'Shell disabled for the local probe';
	function fatal(error) {
		if (process.connected) process.send({ type: 'fatal', error: error.message }, () => app.exit(1));
		else app.exit(1);
	}
	app.once('ready', () => {
		try {
			const ses = session.defaultSession;
			assert.equal(ses.storagePath, dir('session'));
			ses.on('will-download', event => event.preventDefault());
			ses.webRequest.onBeforeRequest((request, done) => {
				const url = new URL(request.url);
				if (!armed && owned && request.resourceType === 'mainFrame' && url.href === `${ORIGIN}/`) rootBlocked = true;
				const allowed = armed && request.webContentsId === owned?.id && request.method === 'GET' && (
					request.resourceType === 'mainFrame' ? url.href === fixtureURL : request.resourceType !== 'subFrame' &&
						((url.origin === ORIGIN && url.pathname.startsWith('/_next/static/')) || ['blob:', 'data:'].includes(url.protocol)));
				done({ cancel: !allowed });
			});
			guarded = true;
		} catch (error) { fatal(error); }
	});
	app.once('browser-window-created', (_event, win) => {
		try {
			assert.ok(guarded, 'Network guard is not active');
			assert.equal(app.getPath('userData'), dir('profile-dev'));
			owned = win.webContents;
			win.setContentSize(viewport.width, viewport.height);
			owned.on('will-attach-webview', event => event.preventDefault());
			function stopped() {
				if (!rootBlocked) return;
				owned.removeListener('did-stop-loading', stopped);
				try {
					win.show();
					win.focus();
					process.send({ type: 'ready', pid: process.pid, electron: process.versions.electron, profile: app.getPath('userData'),
						sessionData: owned.session.storagePath, targetId: owned.getOrCreateDevToolsTargetId() });
				} catch (error) { fatal(error); }
			}
			owned.on('did-stop-loading', stopped);
		} catch (error) { fatal(error); }
	});
	process.once('disconnect', () => app.quit());
	process.on('message', message => {
		if (message?.type === 'close') app.quit();
		if (message?.type === 'arm' && guarded && owned && !owned.isDestroyed() && !armed) {
			armed = true;
			process.send({ type: 'armed' });
		}
	});
	require('../../electron/main.cjs');
}

if (process.versions.electron && process.env.LH_PERF_LOCAL_ELECTRON) worker();
module.exports = { launchElectron };
