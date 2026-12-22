'use strict';

const fs = require('node:fs');
const path = require('node:path');

const GROUP = 'notes';
const CHAT_ID = 'chat_long';
const PLUGIN = 'session-notes';
const MARKER = 'Synthetic Notes perf fixture';
const CALL = `/api/plugins/${PLUGIN}/call`;
const READ = Buffer.from(JSON.stringify({ operation: 'read-note', input: { sessionId: CHAT_ID } }));

// Call only in the launcher's isolated branch, after creating the new session
// directories and before spawning perf-next. The code is the staged Core
// package, not a copied Community plugin or a mock HTTP response.
function prepareNotesScratch(scratch) {
	const root = fs.realpathSync(path.resolve(__dirname, '../..'));
	const perfDir = path.join(root, 'node_modules', '.perf');
	if (path.dirname(scratch) !== perfDir || !/^session-[a-zA-Z0-9]+$/.test(path.basename(scratch))) {
		throw new Error('Notes requires a perf-session scratch directory');
	}
	const data = path.join(scratch, 'data');
	for (const dir of [scratch, data]) {
		if (fs.realpathSync(dir) !== dir || !fs.lstatSync(dir).isDirectory()) throw new Error('Notes scratch is redirected');
	}
	// Next production bootstrap discovers dotenv files in its app directory.
	// Do not consume a developer's overrides even with LH_IGNORE_ENV_KEYS=1.
	for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
		if (fs.lstatSync(path.join(root, name), { throwIfNoEntry: false })) throw new Error('Notes scratch server requires a worktree without production dotenv files');
	}
	const code = path.join(root, 'core-plugins', PLUGIN);
	for (const name of ['manifest.json', 'main.js', 'backend.cjs', 'styles.css']) {
		const file = path.join(code, name);
		if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() || fs.realpathSync(file) !== file) {
			throw new Error('Notes requires the staged Core Session Notes package in this worktree');
		}
	}
	const coreData = path.join(data, 'core-plugin-data');
	const notes = path.join(coreData, PLUGIN);
	// Nonrecursive mkdir and wx: fail rather than reuse a directory or clobber
	// a file. The launcher owns cleanup of the entire scratch tree.
	fs.mkdirSync(coreData, { mode: 0o700 });
	fs.mkdirSync(notes, { mode: 0o700 });
	fs.writeFileSync(path.join(notes, `${CHAT_ID}.md`), MARKER, { flag: 'wx', mode: 0o600 });
	fs.writeFileSync(path.join(data, 'plugins-state.json'), JSON.stringify({ version: 1, enabled: { [PLUGIN]: true }, communityEnabled: false }),
		{ flag: 'wx', mode: 0o600 });
}

// config.url must be the IPC-reported origin of the child perf-next server,
// never the user's --url. Do not register a second Electron webRequest hook.
function isNotesScratch(config) {
	return config.isolated === true && Array.isArray(config.groups) && config.groups.includes(GROUP) &&
		/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(config.url) && Number(config.url.split(':').at(-1)) <= 65535;
}

function allowsNotesRead(config, request) {
	if (request.method !== 'POST' || !isNotesScratch(config) || request.url !== config.url + CALL ||
		request.resourceType !== 'xhr' || request.initiatorOrigin !== config.url) return false;
	// ctx.call serializes exactly this JSON; accept only inline bytes for that
	// read, not a file/blob, other fixture IDs, save-note, or another operation.
	const chunks = request.uploadData;
	if (!Array.isArray(chunks) || !chunks.length) return false;
	let offset = 0;
	for (const part of chunks) {
		if (!part || typeof part !== 'object' || part.file !== undefined || part.blobUUID !== undefined ||
			!Buffer.isBuffer(part.bytes) || !part.bytes.length ||
			offset + part.bytes.length > READ.length || !part.bytes.equals(READ.subarray(offset, offset + part.bytes.length))) return false;
		offset += part.bytes.length;
	}
	return offset === READ.length;
}

const PANEL = '[data-session-surface] [data-right-panel]';
const OPEN = '[data-session-surface] button[data-plugin-action="session-notes/open-notes"][aria-label="Open Notes"]';
const OPEN_SIDE = '[data-session-surface] button[aria-label="Open Side Chat"]';
const CLOSE = `${PANEL} [data-right-panel-tab-close][aria-label="Close Notes"]`;
const CLOSE_SIDE = `${PANEL} [data-right-panel-tab-close]:is([aria-label="Close Side Chat"], [aria-label="Close side conversation"])`;

// Stringified alongside perf-renderer's install. The factory has no free Node
// variables. A captured editor node proves that the return is not a remount.
function createNotesCondition({ q, rect, shown, hits, condition }) {
	const tab = title => `[data-right-panel-header] [role="tab"][title="${title}"]`;
	const notesTab = tab('Notes'), sideTab = tab('Side Chat');
	const editor = '.lh-session-notes .cm-editor .cm-content[contenteditable="true"][aria-label="Session notes"]';
	const sideInput = '[data-testid="side-thread-panel"] textarea[data-testid="side-thread-input"]';
	let openedEditor;
	return (spec, mark) => {
		if (spec.type !== 'notes' || !condition({ type: 'chat', id: spec.id })) return false;
		const surface = q(`[data-page-main-body][data-chat-id="${spec.id}"]`)?.closest('[data-session-surface]');
		if (!surface) return false;
		const panel = q('[data-right-panel]', surface);
		if (!panel) return false;
		const notes = q(notesTab, panel), side = q(sideTab, panel);
		if (spec.phase === 'closed') {
			return !notes && !side && !q(editor, panel) && !q(sideInput, panel) && condition({ type: 'panelClosed' });
		}
		const bodyOf = tab => {
			const body = document.getElementById(tab?.getAttribute('aria-controls') ?? '');
			return body?.matches('[role="tabpanel"]') && panel.contains(body) && body.getAttribute('aria-labelledby') === tab?.id ? body : null;
		};
		const notesBody = bodyOf(notes), sideBody = bodyOf(side);
		const active = (tab, body) => tab?.getAttribute('aria-selected') === 'true' && shown(tab, .99) && shown(body, .99) &&
			!body.closest('[aria-hidden="true"]') && panel.querySelectorAll('[role="tab"][aria-selected="true"]').length === 1;
		const settled = shown(panel, .99) && rect(panel).width > 1 && !panel.hasAttribute('data-right-panel-motion');
		mark('panelSettled', settled);
		const note = notesBody && q(editor, notesBody);
		if (spec.phase === 'side') {
			const selected = active(side, sideBody);
			mark('sideChatSelected', selected);
			const retained = !!openedEditor && note === openedEditor && notes?.getAttribute('aria-selected') === 'false' &&
				notesBody.hidden && notesBody.inert && notesBody.getAttribute('aria-hidden') === 'true';
			mark('notesRetained', retained);
			const input = sideBody && q(sideInput, sideBody);
			const ready = selected && input?.value === '' && !input.disabled && !input.readOnly && !q('[role="alert"]', sideBody) &&
				!!hits(`${spec.panel} ${sideInput}`);
			mark('sideEditorReady', ready);
			return settled && retained && ready && condition({ type: 'panelOpen' }) ? { tab: 'Side Chat', notesRetained: true } : false;
		}
		if (spec.phase !== 'open' && spec.phase !== 'return') return false;
		const selected = active(notes, notesBody);
		mark('notesSelected', selected);
		const line = note && q('.cm-line', note);
		const status = notesBody && q('.lh-session-notes-error', notesBody);
		const ready = selected && note?.isContentEditable && status?.hidden && line?.textContent === spec.marker &&
			shown(line, .99) && !!hits(`${spec.panel} ${editor}`);
		mark('notesEditorReady', ready);
		if (!settled || !ready || side || q(sideInput, panel)) return false;
		if (spec.phase === 'open') {
			const focused = document.activeElement === note;
			mark('notesEditorFocused', focused);
			if (!focused) return false;
			openedEditor = note;
		} else if (note !== openedEditor) return false;
		return { tab: 'Notes', notesRetained: spec.phase === 'return' };
	};
}

async function runNotes(driver, must) {
	must(isNotesScratch(driver.config), 'Notes requires the privately spawned fixture server');
	const context = { chatId: CHAT_ID };
	const state = phase => ({ type: 'notes', phase, id: CHAT_ID, panel: PANEL, marker: MARKER });
	await driver.load(CHAT_ID);
	await driver.target(OPEN); // wait for the real plugin and enabled action
	await driver.wait('check', [state('closed')], 'Notes needs an initially empty right panel');
	if (!await driver.click('notes.open', OPEN, state('open'), false, context)) return;
	if (!await driver.click('notes.side_chat.open', OPEN_SIDE, state('side'), false, context)) return;
	if (!await driver.click('notes.side_chat.close_return', CLOSE_SIDE, state('return'), false, context)) return;
	await driver.click('notes.close', CLOSE, state('closed'), false, context);
}

module.exports = { GROUP, prepareNotesScratch, allowsNotesRead, createNotesCondition, runNotes };
