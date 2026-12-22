#!/usr/bin/env node
"use strict";

// Run directly with Node, not npm or a shell wrapper. The same file is the
// isolated Electron entrypoint (like the launcher in the preferences smoke).
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { parseArgs } = require('node:util');

const ROOT = path.resolve(__dirname, '..');
const GROUPS = ['plan', 'plan-short', 'plan-mid', 'search', 'search-now', 'search-warm', 'zoom', 'entry', 'settings', 'settings-after-plan',
	'themes', 'themes-after-plan', 'panel', 'panel-after-plan', 'sidebar', 'sidebar-search'];
const AUDIT_GROUPS = ['notes', 'themes-after-search', 'panel-after-search', 'document-load', 'zoom-short', 'zoom-double', 'scroll-audit', 'sidebar-toggle', 'settings-sections', 'entry-after-plan', 'entry-after-search', 'knowledge-table'];
const PREFIX = 'LH_PERF ';
const USAGE = `Usage: node scripts/perf-session.cjs [--url http://127.0.0.1:3193] [--repetitions 1]
  [--isolated-server] [--only groups] [--timeout-ms 12000] [--out node_modules/.perf/results.jsonl]
Default groups: ${GROUPS.join(',')}
Opt-in audit groups (--only): ${AUDIT_GROUPS.join(',')}
Use a read-only loopback server with only the synthetic chat_long, chat_short and chat_mid fixtures. No existing Electron/server is reused or stopped.
--isolated-server creates a private Next server from the production build and synthetic fixtures, enabling real appearance saves only in the theme groups.
Notes is isolated-only and permits just the synthetic note read.
Requests 948x1033 content DIPs; records the actual size. Entry only edits a scratch draft; paste uses no system clipboard.
Output: JSONL on stdout (or a new file under node_modules/.perf). A failed check or an interaction over 120 ms exits 1.
Full document loads are reported separately without the interaction time limit.`;

function options() {
	const { values: v } = parseArgs({ options: {
		'isolated-server': { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, url: { type: 'string' }, repetitions: { type: 'string' },
		only: { type: 'string' }, 'timeout-ms': { type: 'string' }, out: { type: 'string' },
	} });
	if (v.help) return null;
	let url;
	try { url = new URL(v.url ?? process.env.LH_DEV_URL ?? 'http://127.0.0.1:3193'); }
	catch { throw Error('Expected a loopback HTTP(S) URL.'); }
	if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
		url.username || url.password || url.search || url.hash || url.pathname !== '/') throw Error('Expected a bare loopback HTTP(S) origin.');
	const groups = [...new Set(v.only?.split(',').map(g => g.trim()) ?? GROUPS)];
	if (groups.some(g => !GROUPS.includes(g) && !AUDIT_GROUPS.includes(g))) throw Error('Unknown group in --only.');
	if (groups.includes('notes') && !v['isolated-server']) throw Error('Notes requires --isolated-server');
	const integer = (raw, fallback, min, max) => {
		const n = Number(raw ?? fallback);
		if (!Number.isSafeInteger(n) || n < min || n > max) throw Error(`Expected an integer in ${min}..${max}.`);
		return n;
	};
	return { isolated: !!v['isolated-server'], url: url.origin, groups, repetitions: integer(v.repetitions, 1, 1, 100),
		timeout: integer(v['timeout-ms'], 12000, 1000, 60000), out: v.out };
}

async function run() {
	let opts;
	try { opts = options(); } catch (error) { console.error(`${error.message}\n${USAGE}`); process.exitCode = 2; return; }
	if (!opts) { console.log(USAGE); return; }
	const perfDir = path.join(ROOT, 'node_modules', '.perf');
	fs.mkdirSync(perfDir, { recursive: true, mode: 0o700 });
	if (fs.realpathSync(perfDir) !== fs.realpathSync(ROOT) + '/node_modules/.perf') throw Error('Scratch directory is redirected.');
	let fd;
	if (opts.out) {
		const out = path.resolve(ROOT, opts.out), parent = fs.realpathSync(path.dirname(out));
		if (parent !== perfDir && !parent.startsWith(perfDir + path.sep)) throw Error('Output must be under node_modules/.perf.');
		fd = fs.openSync(path.join(parent, path.basename(out)), 'wx', 0o600);
	}
	const write = record => {
		const line = JSON.stringify(record) + '\n';
		if (fd === undefined) process.stdout.write(line);
		else fs.writeFileSync(fd, line);
	};
	let scratch, child, deadline, hardKill, server;
	function stop(signal) {
		if (!child || child.exitCode !== null || child.signalCode !== null) return;
		child.kill(signal);
		hardKill ??= setTimeout(() => child.kill('SIGKILL'), 2500);
	}
	const interrupt = () => stop('SIGTERM');
	try {
		scratch = fs.mkdtempSync(path.join(perfDir, 'session-'));
		for (const name of ['home', 'profile', 'profile-dev', 'session', 'temp', 'data', 'crashes', 'cache']) fs.mkdirSync(path.join(scratch, name));
		const dir = name => path.join(scratch, name);
		fs.writeFileSync(dir('auth.json'), '{}', { mode: 0o600 });
		const pass = ['PATH', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY', 'LANG', 'LC_ALL'];
		const env = Object.fromEntries(pass.filter(key => process.env[key]).map(key => [key, process.env[key]]));
		if (opts.isolated) {
			// Only this child may receive theme PUTs. Never enable writes to a supplied URL.
			const chats = dir('data/chats');
			fs.mkdirSync(chats);
			for (const name of ['chat_long.json', 'chat_mid.json', 'chat_short.json']) {
				fs.copyFileSync(path.join(perfDir, 'data/chats', name), path.join(chats, name));
			}
			if (opts.groups.includes('notes')) require('./lib/perf-notes.cjs').prepareNotesScratch(scratch);
			server = spawn(process.execPath, [path.join(__dirname, 'lib/perf-next.cjs')], {
				cwd: ROOT, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
				env: { ...env, HOME: dir('home'), NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
					LH_IGNORE_ENV_KEYS: '1', LH_DATA_DIR: dir('data'), LH_AUTH_FILE: dir('auth.json') },
			});
			const [port] = await Promise.race([once(server, 'message', { signal: AbortSignal.timeout(30000) }), once(server, 'exit').then(() => [])]);
			if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Scratch server startup failed');
			opts.url = `http://127.0.0.1:${port}`;
		}
		const { out, ...config } = opts;
		const electron = require('electron'); // resolve the bundled binary, not a command on PATH
		child = spawn(electron, [__filename], { cwd: ROOT, shell: false, windowsHide: true,
			stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, LH_PERF_WORKER: JSON.stringify({ ...config, scratch }),
				LH_DEV_URL: opts.url, HOME: dir('home'), USERPROFILE: dir('home'), APPDATA: dir('home'), LOCALAPPDATA: dir('home'),
				XDG_CONFIG_HOME: dir('home'), XDG_CACHE_HOME: dir('cache'), XDG_DATA_HOME: dir('data'),
				TMPDIR: dir('temp'), TMP: dir('temp'), TEMP: dir('temp'), LH_DATA_DIR: dir('data'), LH_AUTH_FILE: dir('auth.json') }, });
		server?.once('exit', interrupt);
		process.once('SIGINT', interrupt);
		process.once('SIGTERM', interrupt);
		const closed = once(child, 'close');
		// Hard upper bound in case of a stuck renderer or failed app startup.
		deadline = setTimeout(() => stop('SIGTERM'), 40000 + opts.repetitions * (120 + 100 * opts.timeout));
		child.stderr.resume(); // app logs may contain paths or user data; discard
		const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
		const timings = require('./lib/perf-summary.cjs').createPerfSummary();
		let summary;
		for await (const line of lines) {
			if (!line.startsWith(PREFIX)) continue;
			const record = JSON.parse(line.slice(PREFIX.length));
			if (record.type === 'summary') {
				summary = timings.finish(record);
				write(summary);
			} else {
				timings.add(record);
				write(record);
			}
		}
		const [code, signal] = await closed;
		if (!summary) write({ type: 'fatal', error: 'Electron stopped before the benchmark summary', code, signal });
		if (code !== 0 || !summary?.passed) process.exitCode = 1;
	} finally {
		stop('SIGTERM');
		if (child?.pid && child.exitCode === null && child.signalCode === null) await once(child, 'close').catch(() => {});
		if (server?.pid && server.exitCode === null && server.signalCode === null) {
			const closed = once(server, 'close');
			server.kill('SIGTERM');
			await closed;
		}
		clearTimeout(deadline);
		clearTimeout(hardKill);
		process.removeListener('SIGINT', interrupt);
		process.removeListener('SIGTERM', interrupt);
		if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
		if (fd !== undefined) fs.closeSync(fd);
	}
}

if (process.versions.electron && process.env.LH_PERF_WORKER) {
	require('./lib/perf-driver.cjs').worker(JSON.parse(process.env.LH_PERF_WORKER), ROOT, PREFIX);
} else {
	run().catch(error => { console.error(`perf-session: ${error.code ?? error.message}`); process.exitCode = 1; });
}
