"use strict";

// Stringified into the real page; must not close over Node state.
function install(s) {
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
	function geometry() {
		const dpr = devicePixelRatio, b = rect(chat()), chip = rect(q(s.chip));
		return { factor: Number(document.documentElement.style.getPropertyValue('--lh-zoom')) || 0,
			dpr, viewportW: innerWidth, viewportH: innerHeight, mainW: b?.width ?? 0,
			mainH: b?.height ?? 0, chipDeviceH: (chip?.height ?? 0) * dpr, panelW: panelWidth() };
	}
	function zoomState(g, base, factor, withPanel) {
		const cssFactor = Math.abs(g.factor - factor) < .001;
		const pixelRatio = Math.abs(g.dpr / base.dpr - factor) < .002;
		const geometryReady = pixelRatio && g.mainW > 0 && g.mainH > 0 && base.chipDeviceH > 0 &&
			Math.abs(g.chipDeviceH - base.chipDeviceH * factor) <= 3 &&
			Math.abs(g.viewportW * g.dpr - base.viewportW * base.dpr) <= 4 &&
			(withPanel ? g.panelW > 1 : g.panelW <= 1);
		return { cssFactor, pixelRatio, geometry: geometryReady };
	}
	function condition(spec, mark = () => {}, events = {}) {
		const { type, id } = spec;
		switch (type) {
		case 'chat': {
			const main = chat();
			const ready = location.pathname === `/chat/${id}` && main?.dataset.chatId === id && !q(s.loading) && shown(main, .99);
			return ready && (!spec.sidebar || !!q(`[data-session-id="${id}"][aria-current="page"]`));
		}
		case 'plan': {
			const svg = q(s.svg), frame = q(s.cover), box = rect(svg);
			const nodes = svg?.querySelectorAll('[data-testid^="plan-node-"]').length ?? 0;
			const links = svg?.querySelectorAll('a[href^="#"]').length ?? 0;
			mark('svg', !!box?.width && !!box.height && nodes > 0);
			const opacity = !!svg && shown(frame) && shown(svg) && Number(getComputedStyle(svg.parentElement).opacity) >= .99;
			mark('opacity', opacity);
			mark('links', !!links && (!spec.links || links === spec.links));
			return opacity && nodes > 0 && (spec.links ? links === spec.links && nodes === spec.links : true) ? { nodes, links } : false;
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
		case 'findHistory': {
			const focused = shown(q(s.find)) && document.activeElement === q(s.findInput);
			mark('focused', focused);
			return focused && !!q(`${s.transcript}[data-full-history]`) && !q('[data-testid="load-earlier-messages"]');
		}
		case 'findResult': {
			const all = CSS.highlights?.get('lh-session-find');
			const active = CSS.highlights?.get('lh-session-find-active');
			const count = all?.size ?? 0, first = q(s.findCount)?.textContent === `1/${spec.count}`;
			const selected = first && count === spec.count && active?.size === 1 && q(s.findInput)?.value === spec.query;
			mark('count', selected);
			if (!selected) return false;
			const [range] = active;
			const verified = range.toString().toLowerCase() === spec.query.toLowerCase();
			const visible = verified && intersects(range.getBoundingClientRect(), rect(scroller()));
			mark('activeVisible', visible);
			return verified && (!spec.visible || visible) ? { matches: count, activeVisible: visible } : false;
		}
		case 'findClosed': return !q(s.find) && !CSS.highlights?.has('lh-session-find') && !CSS.highlights?.has('lh-session-find-active');
		case 'settings': {
			const dialog = q(s.settings);
			mark('shown', shown(dialog));
			return shown(dialog, .99) && shown(q('[data-testid="settings-close"]', dialog));
		}
		case 'settingsClosed': return !q(s.settings);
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
			return panel()?.hidden && panelWidth() <= 1 && !panel()?.hasAttribute('data-right-panel-motion');
		}
		case 'panelClosed': return panelWidth() <= 1 && !q(s.sideInput) && !panel()?.hasAttribute('data-right-panel-motion');
		case 'sidebar': return shown(q('[data-session-sidebar][aria-hidden="false"]')) && rect(q('[data-session-sidebar]')).width >= 240;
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
		return new Promise(resolve => {
			const frame = ts => {
				const frameNow = now();
				run.frames.push([ts, frameNow]);
				if (run.frames.length === 1) resolve(true); // baseline rAF, before main sends input
				else if (spec.type === 'zoomBurst') {
					const g = geometry();
					run.observations.push({ t: now(), frame: frameNow, g });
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
		now, hits, geometry, check: condition, arm, done: () => current.done,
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
