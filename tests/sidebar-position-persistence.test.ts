import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { describe, it } from "node:test";
import {
	parseSideThreadMode,
	readSavedSideThreadFrame,
	readSavedSideThreadMode,
	SIDE_THREAD_FRAME_KEY,
	SIDE_THREAD_MODE_KEY,
	writeSavedSideThreadFrame,
	writeSavedSideThreadMode,
} from "../components/side-thread-float.ts";
import { sideThreadReducer } from "../components/use-side-thread.ts";
import {
	clampScrollTop,
	parseSidebarScrollTop,
	readSidebarScrollTop,
	SIDEBAR_SCROLL_KEY,
	writeSidebarScrollTop,
} from "../components/sidebar-scroll-persistence.ts";

const require = createRequire(import.meta.url);
const { PREFERRED_DESKTOP_PORT, parsePreferredDesktopPort, resolveDesktopPort } = require("../electron/desktop-port.cjs") as {
	PREFERRED_DESKTOP_PORT: number;
	parsePreferredDesktopPort: (env?: Record<string, string | undefined>) => number;
	resolveDesktopPort: (opts?: { preferredPort?: number; host?: string }) => Promise<number>;
};

function memoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => { map.set(key, value); },
		map,
	};
}

describe("electron desktop-port: stable origin preserves localStorage across restarts", () => {
	it("parses LH_DESKTOP_PORT or defaults to PREFERRED_DESKTOP_PORT", () => {
		assert.equal(parsePreferredDesktopPort({}), PREFERRED_DESKTOP_PORT);
		assert.equal(parsePreferredDesktopPort({ LH_DESKTOP_PORT: "42123" }), 42123);
		assert.equal(parsePreferredDesktopPort({ LH_DESKTOP_PORT: "80" }), PREFERRED_DESKTOP_PORT);
		assert.equal(parsePreferredDesktopPort({ LH_DESKTOP_PORT: "70000" }), PREFERRED_DESKTOP_PORT);
		assert.equal(parsePreferredDesktopPort({ LH_DESKTOP_PORT: "nope" }), PREFERRED_DESKTOP_PORT);
	});

	it("returns the preferred port when free and falls back to an ephemeral port when occupied", async () => {
		// Reserve an unused probe port, release it, then test preferred binding.
		const probe = await resolveDesktopPort({ preferredPort: 0 });
		const bound = await resolveDesktopPort({ preferredPort: probe });
		assert.equal(bound, probe);

		// Occupy a port and verify fallback assigns a distinct free port.
		const blocker = net.createServer();
		await new Promise<void>((resolve, reject) => {
			blocker.once("error", reject);
			blocker.listen(0, "127.0.0.1", () => resolve());
		});
		try {
			const occupied = (blocker.address() as net.AddressInfo).port;
			const fallback = await resolveDesktopPort({ preferredPort: occupied });
			assert.notEqual(fallback, occupied);
			assert.ok(fallback >= 1024 && fallback <= 65535);
		} finally {
			await new Promise<void>((resolve) => blocker.close(() => resolve()));
		}
	});

	it("wires resolveDesktopPort into electron/main.cjs for the packaged server URL", () => {
		const mainSrc = readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
		assert.match(mainSrc, /require\("\.\/desktop-port\.cjs"\)/);
		assert.match(mainSrc, /await resolveDesktopPort\(/);
	});
});

describe("side-thread frame and docked/floating mode persistence", () => {
	it("round-trips valid frames and rejects malformed storage values", () => {
		const storage = memoryStorage();
		assert.equal(readSavedSideThreadFrame(storage), null);
		const frame = { x: 180, y: 96, width: 460, height: 340 };
		assert.equal(writeSavedSideThreadFrame(frame, storage), true);
		assert.deepEqual(readSavedSideThreadFrame(storage), frame);

		storage.setItem(SIDE_THREAD_FRAME_KEY, '{"x":10,"y":20,"width":0,"height":300}');
		assert.equal(readSavedSideThreadFrame(storage), null);
		storage.setItem(SIDE_THREAD_FRAME_KEY, "not-json");
		assert.equal(readSavedSideThreadFrame(storage), null);
		assert.equal(readSavedSideThreadFrame(null), null);
		assert.equal(writeSavedSideThreadFrame(frame, null), false);
	});

	it("round-trips docked/floating mode and restores it on open via sideThreadReducer", () => {
		const storage = memoryStorage();
		assert.equal(parseSideThreadMode("invalid"), null);
		assert.equal(readSavedSideThreadMode(storage), null);
		assert.equal(writeSavedSideThreadMode("panel", storage), true);
		assert.equal(storage.getItem(SIDE_THREAD_MODE_KEY), "panel");
		assert.equal(readSavedSideThreadMode(storage), "panel");

		const anchor = { kind: "composer" as const };
		const reopened = sideThreadReducer(null, {
			type: "open",
			segmentId: "seg-1",
			anchor,
			preferredMode: readSavedSideThreadMode(storage) ?? undefined,
		});
		assert.equal(reopened?.mode, "panel");

		// Explicit mode switch back to popover persists and wins on next cold open.
		assert.equal(writeSavedSideThreadMode("popover", storage), true);
		const floated = sideThreadReducer(null, {
			type: "open",
			segmentId: "seg-2",
			anchor,
			preferredMode: readSavedSideThreadMode(storage) ?? undefined,
		});
		assert.equal(floated?.mode, "popover");
	});

	it("persists side-thread drag/resize across pointerup, pointercancel, lostpointercapture, and pagehide/unmount", () => {
		const src = readFileSync(new URL("../components/side-thread.tsx", import.meta.url), "utf8");
		assert.match(src, /readSavedSideThreadFrame/);
		assert.match(src, /writeSavedSideThreadFrame/);
		assert.match(src, /addEventListener\("pointerup"/);
		assert.match(src, /addEventListener\("pointercancel"/);
		assert.match(src, /addEventListener\("lostpointercapture"/);
		assert.match(src, /addEventListener\("pagehide"/);
	});
});

describe("left sidebar scroll persistence", () => {
	it("parses, saves, reads, and clamps sidebar scrollTop safely", () => {
		const storage = memoryStorage();
		assert.equal(readSidebarScrollTop(storage), null);
		assert.equal(parseSidebarScrollTop("-10"), null);
		assert.equal(parseSidebarScrollTop("NaN"), null);
		assert.equal(writeSidebarScrollTop(245.6, storage), true);
		assert.equal(storage.getItem(SIDEBAR_SCROLL_KEY), "246");
		assert.equal(readSidebarScrollTop(storage), 246);
		assert.equal(clampScrollTop(500, 700, 400), 300);
		assert.equal(clampScrollTop(120, 700, 400), 120);
		assert.equal(clampScrollTop(-5, 700, 400), 0);
	});

	it("wires sidebar scroll persistence into SessionsSidebar", () => {
		const src = readFileSync(new URL("../components/sidebar.tsx", import.meta.url), "utf8");
		assert.match(src, /readSidebarScrollTop/);
		assert.match(src, /writeSidebarScrollTop/);
		assert.match(src, /clampScrollTop/);
	});
});
