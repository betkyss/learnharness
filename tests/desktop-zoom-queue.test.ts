import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createRequire } from "node:module";

const { createZoomQueue } = createRequire(import.meta.url)("../electron/zoom-queue.cjs");
function fixture() {
	const changes: number[] = [];
	const ids: number[] = [];
	const queue = createZoomQueue({
		getZoomFactor: () => changes.at(-1) ?? 1,
		setZoomFactor: (n: number) => changes.push(n),
		isDestroyed: () => false,
		send: (channel: string, factor: number, id: number) => {
			assert.equal(channel, "lh:zoom"); assert.equal(factor, changes.at(-1)); ids.push(id);
		},
	}, [.9, 1, 1.1, 1.25]);
	return { changes, ids, queue };
}

test("four quick zoom commands show all four native steps in order, never merging repeats", () => {
	const { changes, ids, queue } = fixture();
	for (const d of [1, 1, -1, -1]) queue.step(d);
	assert.deepEqual(changes, [1.1]);
	queue.acknowledge(-1);
	assert.deepEqual(changes, [1.1]);
	queue.acknowledge(ids[0]); queue.acknowledge(ids[0]);
	assert.deepEqual(changes, [1.1, 1.25]);
	queue.acknowledge(ids[1]); queue.acknowledge(ids[2]); queue.acknowledge(ids[3]);
	assert.deepEqual(changes, [1.1, 1.25, 1.1, 1]);
});

test("zoom reset is ordered, bounded and isolated across documents and windows", () => {
	const a = fixture(), b = fixture();
	for (const d of [1, 1, 1, 0, -1]) a.queue.step(d);
	b.queue.step(-1);
	a.queue.acknowledge(a.ids[0]); a.queue.acknowledge(a.ids[1]);
	assert.deepEqual(a.changes, [1.1, 1.25, 1]);
	a.queue.reset(); a.queue.step(1); a.queue.step(0); a.queue.acknowledge(a.ids[2]);
	assert.deepEqual(a.changes, [1.1, 1.25, 1, 1.1]);
	assert.deepEqual(b.changes, [.9]);
	a.queue.reset(); b.queue.reset();
});

test("a suspended window retries its current frame without skipping a step", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { changes, ids, queue } = fixture();
	queue.step(1); queue.step(1);
	t.mock.timers.tick(1000);
	assert.deepEqual(ids, [1, 1]);
	assert.deepEqual(changes, [1.1]);
	queue.acknowledge(1);
	assert.deepEqual(changes, [1.1, 1.25]);
	queue.reset();
	t.mock.timers.tick(2000);
	assert.deepEqual(ids, [1, 1, 2]);
});
