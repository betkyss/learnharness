'use strict';

// One FIFO per webContents. Relative commands are resolved against the last
// requested step, not the current (possibly still rendering) native zoom.
function createZoomQueue(contents, ladder) {
	let serial = 0, pending, timer;
	const waiting = [];
	const reset = () => {
		clearTimeout(timer);
		pending = undefined;
		waiting.length = 0;
	};
	function advance() {
		if (pending || !waiting.length) return;
		if (contents.isDestroyed()) return reset();
		const factor = waiting.shift();
		pending = { factor, id: ++serial };
		contents.setZoomFactor(factor);
		requestFrame(pending);
	}
	function requestFrame(step) {
		if (pending !== step) return;
		if (contents.isDestroyed()) return reset();
		// A hidden renderer can suspend rAF. Retry the same frame request;
		// elapsed time alone must never release the next zoom step.
		timer = setTimeout(() => requestFrame(step), 1000);
		contents.send('lh:zoom', step.factor, step.id);
	}
	function acknowledge(id) {
		if (!pending || pending.id !== id) return;
		clearTimeout(timer);
		pending = undefined;
		advance();
	}
	function step(direction) {
		if (contents.isDestroyed()) return;
		const current = waiting.at(-1) ?? pending?.factor ?? contents.getZoomFactor();
		const next = direction === 0 ? 1 : direction > 0
			? ladder.find(f => f > current + 0.001)
			: ladder.findLast(f => f < current - 0.001);
		if (next == null || Math.abs(next - current) < 0.001) return;
		waiting.push(next);
		advance();
	}
	return { step, acknowledge, reset };
}
module.exports = { createZoomQueue };
