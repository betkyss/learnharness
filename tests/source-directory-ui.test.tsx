import React, { act, useLayoutEffect } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { useSourceDirectory } from "../components/source-directory.ts";
import { canRenderSessionTree } from "../components/sidebar.tsx";
import type { ChatListItem, SourceDirectory, SourceOrganization } from "../src/core/index.ts";

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((yes) => { resolve = yes; });
	return { promise, resolve };
}

test("a late POST acknowledgement never overwrites a more recent event-driven hierarchy", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const initial = { organization: { version: 1, folders: [], placements: {} }, sources: [] } satisfies SourceDirectory;
	const snapshot = (name: string): SourceDirectory => ({ ...initial, organization: { ...initial.organization,
		folders: [{ id: "folder", name, parentId: null, createdAt: "now" }],
	} });
	const acknowledge = deferred<Response>();
	const reconcile = deferred<Response>();
	let reconciliationReads = 0;
	let latest = snapshot("Initial");
	let holdRead = false;
	const values = { React, window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (_url: unknown, init?: RequestInit) => {
			if (init?.method === "POST") return acknowledge.promise;
			if (holdRead) { reconciliationReads++; return reconcile.promise; }
			return Response.json(latest);
		},
	};
	const saved = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, values);
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.querySelector("#root")!);
	const callbacks = new Map<string, (data: string) => void>();
	const connect = (): NotifySource => ({ onOpen: () => {}, close: () => {}, onEvent: (name, cb) => { callbacks.set(name, cb); } });
	let change!: ReturnType<typeof useSourceDirectory>["change"];
	const seen: (string | undefined)[] = [];
	function Probe() {
		const state = useSourceDirectory(true);
		change = state.change;
		useLayoutEffect(() => { seen.push(state.directory?.organization.folders[0]?.name); }, [state.directory]);
		return null;
	}
	try {
		await act(async () => { root.render(<ServerEventsProvider connect={connect}><Probe /></ServerEventsProvider>); });
		assert.equal(seen.at(-1), "Initial");
		const write = change({ action: "rename-folder", id: "folder", name: "Sidebar write" });
		await act(async () => {
			latest = snapshot("Later window write");
			callbacks.get("sources-changed")!("{}");
		});
		assert.equal(seen.at(-1), "Later window write");
		holdRead = true;
		await act(async () => {
			acknowledge.resolve(Response.json(snapshot("Sidebar write")));
			// Bounded microtask flush: the response has a JSON body, no real network.
			await acknowledge.promise;
			await new Promise(resolve => setImmediate(resolve));
		});
		assert.equal(seen.at(-1), "Later window write", "do not regress while the reconciliation GET is pending");
		await act(async () => {
			reconcile.resolve(Response.json(snapshot("Newest directory")));
			await write;
		});
		assert.equal(reconciliationReads, 1);
		assert.equal(seen.at(-1), "Newest directory");
		assert.ok(!seen.includes("Sidebar write"));
	} finally {
		await act(async () => { root.unmount(); });
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});

test("canRenderSessionTree prevents flat unfoldered flash while folders are still loading", () => {
	const chats: ChatListItem[] = [
		{ id: "c1", title: "Session 1", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", phase: "plan", messageCount: 1, pendingQuestion: false, pendingProblem: false, busy: false, compacting: false, kind: "teach" },
	];
	const org: SourceOrganization = { version: 1, folders: [{ id: "f1", name: "Math", parentId: null, createdAt: "2026-01-01T00:00:00.000Z" }], placements: { c1: { folderId: "f1" } } };
	assert.equal(canRenderSessionTree({ chats: null, organization: org, foldersSettled: true }), false);
	assert.equal(canRenderSessionTree({ chats, organization: undefined, foldersSettled: false }), false);
	assert.equal(canRenderSessionTree({ chats, organization: org, foldersSettled: false }), true);
	assert.equal(canRenderSessionTree({ chats, organization: undefined, foldersSettled: true }), true);
});

test("useSourceDirectory caches folders across remounts and settles cleanly on initial read failure", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const firstRead = deferred<Response>();
	const secondRead = deferred<Response>();
	let reads = 0;
	const dir: SourceDirectory = {
		organization: { version: 1, folders: [{ id: "f1", name: "Physics", parentId: null, createdAt: "now" }], placements: { c1: { folderId: "f1" } } },
		sources: [],
	};
	const fetchMock = async () => {
		reads++;
		return reads === 1 ? firstRead.promise : secondRead.promise;
	};
	const values = { React, window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true, fetch: fetchMock };
	const saved = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, values);
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.querySelector("#root")!);
	const connect = (): NotifySource => ({ onOpen: () => {}, close: () => {}, onEvent: () => {} });
	const frames: Array<{ folder?: string; settled: boolean }> = [];
	function Probe() {
		const state = useSourceDirectory(true);
		frames.push({ folder: state.directory?.organization.folders[0]?.name, settled: state.settled });
		return null;
	}
	try {
		// First mount: not yet cached, settled starts false while GET is in flight.
		await act(async () => { root.render(<ServerEventsProvider connect={connect}><Probe /></ServerEventsProvider>); });
		assert.deepEqual(frames.at(-1), { folder: undefined, settled: false });

		await act(async () => {
			firstRead.resolve(Response.json(dir));
			await firstRead.promise;
		});
		assert.deepEqual(frames.at(-1), { folder: "Physics", settled: true });

		// Unmount and remount with a pending second GET: SWR cache serves folders on frame 1.
		await act(async () => { root.render(null); });
		const beforeRemount = frames.length;
		await act(async () => { root.render(<ServerEventsProvider connect={connect}><Probe /></ServerEventsProvider>); });
		assert.deepEqual(frames[beforeRemount], { folder: "Physics", settled: true });
		secondRead.resolve(Response.json(dir));
	} finally {
		await act(async () => { root.unmount(); });
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}

	// Separate fetchRef with 500 error: settles so callers gracefully fall back to flat list.
	const dom2 = parseHTML("<html><body><div id='root'></div></body></html>");
	const values2 = { React, window: dom2.window, document: dom2.document, IS_REACT_ACT_ENVIRONMENT: true, fetch: async () => new Response("err", { status: 500 }) };
	const saved2 = new Map(Object.keys(values2).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, values2);
	const root2 = createRoot(dom2.document.querySelector("#root")!);
	let last: { folder?: string; settled: boolean } = { settled: false };
	function FailProbe() {
		const state = useSourceDirectory(true);
		last = { folder: state.directory?.organization.folders[0]?.name, settled: state.settled };
		return null;
	}
	try {
		await act(async () => { root2.render(<ServerEventsProvider connect={connect}><FailProbe /></ServerEventsProvider>); });
		assert.deepEqual(last, { folder: undefined, settled: true });
	} finally {
		await act(async () => { root2.unmount(); });
		for (const [key, descriptor] of saved2) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});
