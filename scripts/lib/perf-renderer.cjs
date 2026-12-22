"use strict";

// Stringified into the real page; must not close over Node state.
function install(s, createNotesCondition) {
	const q = (selector, root = document) => root.querySelector(selector);
	const now = () => performance.now();
	const rect = el => el?.getBoundingClientRect();
	const shown = (el, minOpacity = 0.01) => {
		if (!el || el.closest('[hidden], [inert]')) return false;
		const b = rect(el), css = getComputedStyle(el);
		return b.width > 0 && b.height > 0 && css.visibility === 'visible' && Number(css.opacity) >= minOpacity;
	};
	const intersects = (a, b) => !!a && !!b && a.right > b.left && a.left < b.right && a.bottom >= b.top && a.top < b.bottom;
	const stats = () => ({ elements: document.getElementsByTagName('*').length,
		transcriptRows: q(s.transcript)?.querySelectorAll('[data-transcript-row-id]').length ?? 0 });
	const chat = () => q('[data-page-main-body][data-chat-ready="true"]');
	const scroller = () => q(s.transcript)?.parentElement?.parentElement;
	const panel = () => q(s.panel);
	const panelWidth = () => rect(panel())?.width ?? 0;
	const hits = (selector, scroll = false) => {
		for (const el of document.querySelectorAll(selector)) {
			if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true' || el.closest('[hidden], [inert]')) continue;
			if (scroll) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
			if (!shown(el)) continue;
			const b = rect(el);
			for (const [u, v] of [[.5, .5], [.2, .5], [.8, .5], [.5, .25], [.5, .75]]) {
				const x = Math.round(b.left + b.width * u), y = Math.round(b.top + b.height * v);
				if (el.contains(document.elementFromPoint(x, y))) return { x, y };
			}
		}
		return null;
	};
	function readingViewport(id) {
		const main = chat();
		if (location.pathname !== `/chat/${id}` || main?.dataset.chatId !== id || !shown(main, .99) ||
			q(s.loading) || q(s.cover) || q(s.find) || q(s.settings)) return null;
		const column = q(s.transcript, main), scroll = column?.parentElement?.parentElement;
		if (!scroll || !shown(column)) return null;
		const bounds = rect(scroll), dock = q('.lh-dock-block', main);
		// The dock overlays the scrollport; rows behind its opaque block
		// are not part of the readable viewport.
		const view = { left: Math.max(0, bounds.left), right: Math.min(innerWidth, bounds.right),
			top: Math.max(0, bounds.top), bottom: Math.min(innerHeight, bounds.bottom, rect(dock)?.top ?? Infinity) };
		return view.bottom > view.top && view.right > view.left ? { column, scroll, view } : null;
	}
	const rowSelector = '[data-transcript-row-id], [data-transcript-gap]';
	const overlaps = (b, view) => b.width > 0 && b.height > 0 && b.left < view.right && b.right > view.left && b.top < view.bottom && b.bottom > view.top;
	function readingRows({ column, view }) {
		const visibleRowIds = [];
		let visibleGaps = 0;
		for (const row of column.querySelectorAll(rowSelector)) {
			const box = rect(row);
			if (box.top >= view.bottom) break; // transcript order is vertical
			if (!overlaps(box, view)) continue;
			if (row.hasAttribute('data-transcript-gap')) visibleGaps++;
			else if (Array.from(row.querySelectorAll('[data-transcript-entry-text]')).some(entry =>
				overlaps(rect(entry), view) && shown(entry) && entry.textContent.trim())) visibleRowIds.push(row.dataset.transcriptRowId);
		}
		return { visibleRowIds, visibleGaps };
	}
	function wheelTarget(id, direction, intoGap) {
		const reading = readingViewport(id);
		if (!reading) return null;
		const { column, scroll, view } = reading, visible = readingRows(reading);
		if (!visible.visibleRowIds.length || visible.visibleGaps) return null;
		const top = scroll.scrollTop, height = view.bottom - view.top;
		const maxTop = scroll.scrollHeight - scroll.clientHeight;
		let delta = Math.round(height * .75) * direction, targetId = null;
		if (intoGap) {
			// Land inside a virtual spacer, not just farther down the same
			// mounted chapter. Verify the corresponding real row after input.
			if (!column.hasAttribute('data-full-history')) return null;
			for (const gap of column.querySelectorAll('[data-transcript-gap]')) {
				const box = rect(gap);
				if (box.top < view.bottom || box.height < height / 2) continue;
				delta = Math.round(box.top - view.top + height / 4);
				if (top + delta > maxTop) return null;
				targetId = gap.dataset.transcriptGap;
				break;
			}
			if (!targetId) return null;
		}
		if (top + delta < 0 || top + delta > maxTop) return null;
		// Full-width transcript groups can cover the column's padding.
		// Accept a descendant only if the wheel reaches the main scrollport.
		const x = Math.round(rect(column).left + 18);
		for (let y = Math.ceil(view.top + 8); y < view.bottom - 8; y += 8) {
			const hit = document.elementFromPoint(x, y);
			if (!hit || !column.contains(hit)) continue;
			let node = hit;
			while (node && node !== column && !/^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) node = node.parentElement;
			if (node === column) return { point: { x, y }, top, delta, targetId };
		}
		return null;
	}
	function geometry() {
		const dpr = devicePixelRatio, b = rect(chat()), chip = q(s.chip), chipBox = rect(chip);
		const region = panel(), side = rect(region);
		return { factor: Number(document.documentElement.style.getPropertyValue('--lh-zoom')) || 0,
			dpr, viewportW: innerWidth, viewportH: innerHeight, mainW: b?.width ?? 0, mainH: b?.height ?? 0,
			mainLeft: b?.left ?? null, mainRight: b?.right ?? null, sidebarW: rect(q('[data-session-sidebar]'))?.width ?? 0,
			chipVisible: shown(chip), chipDeviceH: (chipBox?.height ?? 0) * dpr,
			panelW: side?.width ?? 0, panelLeft: side?.left ?? null, panelRight: side?.right ?? null,
			panelVisible: !!region && !region.hidden && shown(q(s.sideInput)), panelMoving: !!region?.hasAttribute('data-right-panel-motion') };
	}
	function zoomState(g, base, factor, withPanel) {
		const cssFactor = Math.abs(g.factor - factor) < .001;
		const scale = g.dpr / base.dpr;
		const pixelRatio = Math.abs(scale - factor) < .002;
		// Both viewport axes should describe the same native content size. Allow
		// CSS viewport rounding; unlike the viewport, the Plan chip can change
		// CSS height at the md breakpoint (e.g. 948 DIPs / 1.25 < 768 CSS px).
		const viewport = pixelRatio && Math.abs(g.viewportW * scale - base.viewportW) <= 2 &&
			Math.abs(g.viewportH * scale - base.viewportH) <= 2;
		const near = (a, b) => a != null && b != null && Math.abs(a - b) <= 2;
		const panelReady = viewport && !g.panelMoving && (withPanel ? g.panelVisible && g.panelW > 1 &&
			near(g.mainRight, g.panelLeft) && near(g.panelRight, g.viewportW) :
			!g.panelVisible && g.panelW <= 1 && near(g.mainRight, g.viewportW));
		const sidebarReady = g.viewportW < 928 ? near(g.sidebarW, 0) : near(g.sidebarW, base.sidebarW);
		const geometryReady = sidebarReady && panelReady && g.chipVisible && g.mainW > 0 && g.mainH > 0 && near(g.mainLeft, g.sidebarW);
		return { cssFactor, pixelRatio, viewport, panel: panelReady, geometry: geometryReady };
	}
	const checkNotes = createNotesCondition?.({ q, rect, shown, hits, condition });
	function condition(spec, mark = () => {}, events = {}) {
		const { type, id } = spec;
		switch (type) {
		case 'notes': return checkNotes(spec, mark);
		case 'chat': {
			const main = chat();
			const ready = location.pathname === `/chat/${id}` && main?.dataset.chatId === id && !q(s.loading) && shown(main, .99);
			return ready && (!spec.sidebar || shown(q(`${s.sidebarRows}[data-session-id="${id}"][aria-current="page"]`)));
		}
		case 'plan': {
			const svg = q(s.svg), frame = q(s.cover), box = rect(svg);
			const nodes = svg?.querySelectorAll('[data-testid^="plan-node-"]').length ?? 0;
			const links = svg?.querySelectorAll('a[href^="#"]').length ?? 0;
			mark('svg', !!box?.width && !!box.height && nodes > 0);
			const opacity = !!svg && shown(frame) && shown(svg) && Number(getComputedStyle(svg.parentElement).opacity) >= .99;
			mark('opacity', opacity);
			const linksReady = links >= spec.minLinks && links <= spec.maxLinks;
			mark('links', linksReady);
			return opacity && nodes === spec.nodes && linksReady ? { nodes, links } : false;
		}
		case 'planClosed':
			return !q(s.cover) && q(s.chip)?.getAttribute('aria-expanded') === 'false' &&
				(!spec.immediate || !!events.planXClick);
		case 'jump': {
			if (q(s.cover) || location.hash !== spec.hash) return false;
			const anchor = document.getElementById(decodeURIComponent(spec.hash.slice(1))), scroll = scroller();
			return !!anchor && !!scroll?.contains(anchor) && anchor.classList.contains('lh-source-highlight') &&
				anchor.textContent.includes(s.marker) && intersects(rect(anchor), rect(scroll));
		}
		case 'transcriptReady': {
			if (!condition({ type: 'chat', id, sidebar: true })) return false;
			const reading = readingViewport(id);
			if (!reading) return false;
			const rows = readingRows(reading);
			return rows.visibleRowIds.length && !rows.visibleGaps ? rows : false;
		}
		case 'transcriptWheel': {
			if (events.transcriptWheel == null) return false;
			const reading = readingViewport(id);
			if (!reading) return false;
			const top = reading.scroll.scrollTop, travelled = (top - spec.top) * Math.sign(spec.delta);
			const { visibleRowIds, visibleGaps } = readingRows(reading);
			// Keep the first transient gap as a milestone too, rather than
			// hiding it by timing only the painted rows after they arrive.
			mark('visibleGap', visibleGaps > 0);
			const moved = travelled >= (spec.targetId ? 1 : Math.abs(spec.delta) * .75);
			mark('scrolled', moved);
			const realRows = visibleRowIds.length > 0 && (!spec.targetId || visibleRowIds.includes(spec.targetId));
			mark('realRowsVisible', moved && realRows);
			return moved && realRows && !visibleGaps ? { scrollTop: top, travelCssPx: travelled, visibleRowIds, visibleGaps } : false;
		}
		case 'indexed': return !!q(`${s.transcript}[data-find-indexed=true]`);
		case 'findHistory': {
			const focused = shown(q(s.find)) && document.activeElement === q(s.findInput);
			mark('focused', focused);
			return focused && !!q(`${s.transcript}[data-full-history]`) && !q('[data-testid="load-earlier-messages"]');
		}
		case 'findResult': {
			const all = CSS.highlights?.get('lh-session-find');
			const active = CSS.highlights?.get('lh-session-find-active');
			const count = all?.size ?? 0, first = q(s.findCount)?.textContent === `${spec.at ?? 1}/${spec.count}`;
			const virtual = !!q(`${s.transcript}[data-find-indexed=true] [data-transcript-gap]`);
			const selected = first && (virtual ? count > 0 && count <= spec.count : count === spec.count) && active?.size === 1 && q(s.findInput)?.value === spec.query;
			mark('count', selected);
			if (!selected) return false;
			const [range] = active;
			const verified = all.has(range) && range.toString().toLowerCase() === spec.query.toLowerCase() &&
				(!spec.passage || range.startContainer.parentElement.closest('[data-transcript-row-id]')?.textContent.includes(spec.passage));
			const visible = verified && intersects(range.getBoundingClientRect(), rect(scroller()));
			mark('activeVisible', visible);
			return verified && (!spec.visible || visible) ? { matches: spec.count, mountedHighlights: count, virtual, activeVisible: visible } : false;
		}
		case 'findClosed': return !q(s.find) && !CSS.highlights?.has('lh-session-find') && !CSS.highlights?.has('lh-session-find-active');
		case 'settings': {
			const dialog = q(s.settings);
			mark('shown', shown(dialog));
			return shown(dialog, .99) && shown(q('[data-testid="settings-close"]', dialog));
		}
		case 'settingsClosed': return !q(s.settings);
		case 'settingsSection': {
			const dialog = q(s.settings);
			const active = shown(dialog, .99) && shown(q(`[data-testid="settings-nav-${spec.section}"][aria-current="true"]`, dialog));
			mark('sectionSelected', active);
			return active && !q('[data-testid="settings-error"]', dialog) && shown(q(spec.content, dialog));
		}
		case 'fontMenu': {
			const menu = q(spec.menu);
			const open = shown(menu) && q(spec.trigger)?.getAttribute('aria-expanded') === 'true';
			mark('menuVisible', open);
			if (!open) return false;
			const options = menu.querySelectorAll('[data-testid="font-list"] [data-idx]').length;
			return options > 1 && document.activeElement === q('[data-testid="font-search"]', menu) &&
				hits(`${spec.menu} [data-testid="font-option-default"]`) ? { options } : false;
		}
		case 'fontMenuClosed': return !q(spec.menu) && q(spec.trigger)?.getAttribute('aria-expanded') === 'false';
		case 'appearance': return shown(q('[data-testid="row-theme"]'));
		case 'theme': return !!q(`${spec.selector}[aria-pressed="true"]`) && document.documentElement.classList.contains(spec.mode) &&
			getComputedStyle(document.documentElement).getPropertyValue('--background').trim() !== spec.oldBackground;
		case 'panelOpen': {
			const visible = shown(q(s.sideInput)) && !panel()?.hidden && panelWidth() > 1;
			mark('visible', visible);
			return visible && !panel()?.hasAttribute('data-right-panel-motion');
		}
		case 'panelHidden': {
			mark('hidden', panel()?.hidden);
			return panel()?.hidden && panelWidth() <= 1 && !panel()?.hasAttribute('data-right-panel-motion') && shown(q(s.show));
		}
		case 'panelClosed': return panelWidth() <= 1 && !q(s.sideInput) && !panel()?.hasAttribute('data-right-panel-motion');
		case 'sidebar': return shown(q(s.sidebar)) && rect(q(s.sidebar)).width >= 240;
		case 'sidebarLayout': {
			if (!condition({ type: 'chat', id })) return false;
			const sidebar = q('[data-session-sidebar]'), main = rect(chat());
			const sidebarBox = rect(sidebar), width = rect(sidebar?.firstElementChild)?.width;
			if (!sidebarBox || !width || sidebar.getAttribute('aria-hidden') !== String(!spec.open) ||
				Math.abs(main.left - sidebarBox.right) > 1) return false;
			const button = spec.open ? s.sidebarClose : s.sidebarOpen;
			const settled = spec.open ? Math.abs(sidebarBox.width - width) <= 1 : sidebarBox.width <= 1;
			return settled && shown(q(button), .99) && hits(button) ? { sidebarW: sidebarBox.width, mainW: main.width } : false;
		}
		case 'knowledgeHome': return location.pathname === '/' && !q(s.knowledge) && !q('[data-testid="graph-loading"]') && !!hits(s.knowledgeOpen);
		case 'knowledgeRows': {
			const overlay = q(s.knowledge), input = q(s.knowledgeSearch);
			if (location.pathname !== '/' || !shown(overlay) || !shown(input) || input.value !== spec.query ||
				q('[role="alert"]', overlay) || !hits(s.knowledgeSearch)) return false;
			const rows = overlay.querySelectorAll('[data-testid^="cluster-group-"]');
			return rows.length === spec.ids.length && spec.ids.every(source => shown(q(`[data-testid="cluster-group-${source}"]`, overlay))) ?
				{ sourceRows: rows.length } : false;
		}
		case 'sidebarSearch': {
			const input = q(s.sidebarSearch), valueReady = shown(input) && input.value === spec.query;
			mark('query', valueReady);
			if (!valueReady) return false;
			const ids = new Set(Array.from(document.querySelectorAll(s.sidebarRows), row => row.dataset.sessionId));
			const rowsReady = (spec.count == null || ids.size === spec.count) && spec.ids.every(id => ids.has(id));
			mark('rows', rowsReady);
			return rowsReady ? { rows: ids.size } : false;
		}
		case 'focused': return shown(q(spec.selector)) && document.activeElement === q(spec.selector);
		case 'editor': {
			const el = q(s.editor);
			const updated = shown(el) && document.activeElement === el && el.textContent === spec.text &&
				el.dataset.empty === String(spec.text.length === 0);
			mark('draft', updated);
			return updated ? { draftChars: spec.text.length, editorH: rect(el).height } : false;
		}
		case 'zoom': {
			const g = geometry(), state = zoomState(g, spec.base, spec.factor, spec.withPanel);
			for (const [key, good] of Object.entries(state)) mark(key, good);
			return state.cssFactor && state.geometry ? g : false;
		}
		default: return false;
		}
	}

	let current;
	const longTasks = [];
	// Keep the delivered and pending entries; a long task ending in the final
	// frame may not yet have invoked the PerformanceObserver callback.
	const tasks = PerformanceObserver.supportedEntryTypes.includes('longtask') ?
		new PerformanceObserver(list => longTasks.push(...list.getEntries())) : null;
	tasks?.observe({ type: 'longtask' });
	window.addEventListener('click', event => {
		if (!current || current.ended || !(event.target instanceof Element)) return;
		if (event.target.closest(s.chip)) current.events.planChipClick ??= now();
		if (event.target.closest(s.x)) current.events.planXClick ??= now();
	}, true);

	function finish(run, ok, reason) {
		if (run.ended) return run.result;
		run.ended = true;
		cancelAnimationFrame(run.raf);
		clearTimeout(run.timer);
		const stop = now();
		run.removeWheelListener?.();
		const timings = [...longTasks, ...tasks?.takeRecords() ?? []]
			.filter(entry => entry.startTime + entry.duration > run.armed)
			.map(entry => [entry.startTime, entry.duration]);
		run.result = { ok, reason, stop, conditionAt: run.conditionAt, nextRafAt: run.nextRafAt,
			frames: run.frames, marks: run.marks, events: run.events, observations: run.observations,
			detail: run.detail, domBefore: run.domBefore, domAfter: stats(), longTasks: tasks ? timings : null,
			visible: document.visibilityState === 'visible' };
		run.resolve(run.result);
		return run.result;
	}
	function arm(spec, timeout) {
		if (current && !current.ended) finish(current, false, 'replaced');
		longTasks.length = 0;
		const run = current = { armed: now(), frames: [], marks: {}, events: {}, observations: [], domBefore: stats() };
		run.done = new Promise(resolve => { run.resolve = resolve; });
		if (spec.type === 'transcriptWheel') {
			const onWheel = event => {
				if (event.isTrusted && Math.sign(event.deltaY) === Math.sign(spec.delta) && q(s.transcript)?.contains(event.target)) {
					run.events.transcriptWheel ??= now();
				}
			};
			window.addEventListener('wheel', onWheel, { capture: true, passive: true });
			run.removeWheelListener = () => window.removeEventListener('wheel', onWheel, true);
		}
		return new Promise(resolve => {
			const frame = ts => {
				const frameNow = now();
				run.frames.push([ts, frameNow]);
				if (run.frames.length === 1) resolve(true); // baseline rAF, before main sends input
				else if (spec.type === 'zoomBurst') {
					const g = geometry();
					const states = spec.factors.map(factor => zoomState(g, spec.base, factor, spec.withPanel));
					run.observations.push({ t: now(), frame: frameNow, g, states });
				} else {
					try {
						const state = condition(spec, (key, ok) => { if (ok) run.marks[key] ??= now(); }, run.events);
						if (state && run.conditionAt != null) {
							run.nextRafAt = frameNow;
							return finish(run, true);
						}
						run.conditionAt = state ? now() : undefined;
						if (state && typeof state === 'object') run.detail = state;
					} catch { return finish(run, false, 'renderer predicate threw'); }
				}
				run.raf = requestAnimationFrame(frame);
			};
			run.timer = setTimeout(() => { resolve(false); finish(run, false, 'condition timed out'); }, timeout);
			run.raf = requestAnimationFrame(frame);
		});
	}
	function selectText(selector) {
		const el = q(selector);
		if (!el || document.activeElement !== el) return false;
		if (el instanceof HTMLInputElement) el.select();
		else if (el.isContentEditable) {
			const range = document.createRange(), selection = getSelection();
			range.selectNodeContents(el);
			selection.removeAllRanges();
			selection.addRange(range);
		} else return false;
		return true;
	}
	function paste(text) {
		const el = q(s.editor);
		if (!el || document.activeElement !== el) return false;
		// Exercise PathInput's paste listener without touching the OS clipboard.
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', text);
		return !el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
	}
	let originalFetch;
	function mockThemes(enable) {
		if (!enable) {
			if (originalFetch) window.fetch = originalFetch;
			originalFetch = undefined;
			return true;
		}
		if (originalFetch) return true;
		originalFetch = window.fetch;
		window.fetch = async (input, init) => {
			// Simulate only the two benchmark theme acknowledgments. No settings
			// or transcript data are transferred to the Electron main process.
			if (input === '/api/settings/appearance' && init?.method === 'PUT') {
				const appearance = JSON.parse(init.body);
				if (['default', 'catppuccin-latte'].includes(appearance?.theme)) return Response.json({ settings: { version: 1, appearance } });
			}
			return originalFetch.call(window, input, init);
		};
		return true;
	}
	window.__lhPerf = {
		now, hits, geometry, selectText, paste, wheelTarget, check: condition, arm, done: () => current.done,
		stop: () => finish(current, true),
		previousTheme: () => ({ light: document.documentElement.classList.contains('light'),
			background: getComputedStyle(document.documentElement).getPropertyValue('--background').trim(),
			latte: !!q('[data-testid="theme-card-catppuccin-latte"][aria-pressed="true"]'),
			default: !!q('[data-testid="theme-card-default"][aria-pressed="true"]') }),
		link: () => q(s.firstLink)?.getAttribute('href') ?? null,
		mockThemes,
	};
	return true;
}

module.exports = { install };
