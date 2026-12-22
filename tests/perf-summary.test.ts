import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { test } from "node:test";

const { createPerfSummary } = createRequire(import.meta.url)("../scripts/lib/perf-summary.cjs");

test("document loads have a separate maximum; lesson switching retains the strict per-action limit", () => {
	const stats = createPerfSummary();
	stats.add({ type: "sample", group: "document-load", ok: true, nextRafMs: 320 });
	stats.add({ type: "sample", group: "sidebar", ok: true, nextRafMs: 120 });
	const result = stats.finish({ samples: 2, failures: 0 });
	assert.equal(result.passed, true);
	assert.equal(result.documentLoads.maxMs, 320);
	assert.equal(result.interactions.maxMs, 120);
	assert.equal(result.interactions.samples, 1);
	stats.add({ type: "sample", group: "sidebar", ok: true, nextRafMs: 120.01 });
	const failed = stats.finish({ samples: 3, failures: 0 });
	assert.equal(failed.interactions.overBudget, 1);
	assert.equal(failed.passed, false);
});

test("missing samples and unverified frames still fail, including document loads", () => {
	for (const group of ["document-load", "zoom"]) {
		const stats = createPerfSummary();
		assert.equal(stats.finish({ samples: 1, failures: 0 }).passed, false);
		stats.add({ type: "sample", group, ok: true, nextRafMs: null });
		assert.equal(stats.finish({ samples: 1, failures: 0 }).passed, false);
	}
});
