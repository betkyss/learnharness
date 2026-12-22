import { test } from "node:test";
import assert from "node:assert/strict";
import { code, type HighlightOptions, type HighlightResult } from "@streamdown/code";
import { transcriptCodePlugin } from "../components/transcript-code.ts";

const options: HighlightOptions = { language: "javascript", themes: ["github-light", "github-dark"], code: "const a = 1;" };
const result = { tokens: [[{ content: options.code }]] } as HighlightResult;

class FakeWorker {
	ids: number[] = [];
	closed = false;
	onmessage?: (event: { data: { id: number; result: HighlightResult } }) => void;
	onerror?: () => void;
	postMessage({ id }: { id: number }) { this.ids.push(id); }
	terminate() { this.closed = true; }
}

function installWorker() {
	const previous = Object.getOwnPropertyDescriptor(globalThis, "Worker");
	Object.defineProperty(globalThis, "Worker", { value: FakeWorker, configurable: true });
	return () => {
		if (previous) Object.defineProperty(globalThis, "Worker", previous);
		else Reflect.deleteProperty(globalThis, "Worker");
	};
}

test("transcript highlighting coalesces identical requests, not distinct code or palettes", t => {
	t.after(installWorker());
	const worker = new FakeWorker();
	const plugin = transcriptCodePlugin(() => worker as unknown as Worker);
	const callbacks: number[] = [];
	assert.equal(plugin.highlight(options, () => callbacks.push(1)), null);
	plugin.highlight(options, () => callbacks.push(2));
	plugin.highlight({ ...options, code: "const b = 1;" }, () => callbacks.push(3));
	plugin.highlight({ ...options, themes: ["github-light", "nord"] }, () => callbacks.push(4));
	assert.deepEqual(worker.ids, [1, 2, 3]);
	for (const id of [3, 1, 1, 2]) worker.onmessage?.({ data: { id, result } });
	assert.deepEqual(callbacks, [4, 1, 2, 3]);
	assert.equal(plugin.highlight(options), result);
	worker.onerror?.();
	assert.ok(worker.closed);
});

test("unavailable worker retries pending code via native plugin exactly once; stale replies ignored", t => {
	t.after(installWorker());
	const worker = new FakeWorker();
	const plugin = transcriptCodePlugin(() => worker as unknown as Worker);
	const native = t.mock.method(code, "highlight", () => result);
	const callback = t.mock.fn();
	plugin.highlight(options, callback);
	worker.onerror?.();
	worker.onmessage?.({ data: { id: 1, result } });
	assert.equal(native.mock.callCount(), 1);
	assert.equal(callback.mock.callCount(), 1);
});
