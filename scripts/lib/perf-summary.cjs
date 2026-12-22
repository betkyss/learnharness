'use strict';

// A fresh document reboots the renderer, unlike switching lessons inside the
// running UI. Keep every measurement, but apply the interaction budget only
// to the latter. An unconfirmed result in either group still fails the run.
function createPerfSummary() {
	const interactions = { samples: 0, unconfirmed: 0, maxMs: null, budgetMs: 120, overBudget: 0 };
	const documentLoads = { samples: 0, unconfirmed: 0, maxMs: null };
	function add(row) {
		if (row.type !== 'sample') return;
		const stats = row.group === 'document-load' ? documentLoads : interactions;
		stats.samples++;
		if (!row.ok || !Number.isFinite(row.nextRafMs) || row.nextRafMs < 0) {
			stats.unconfirmed++;
			return;
		}
		stats.maxMs = Math.max(stats.maxMs ?? 0, row.nextRafMs);
		if (stats === interactions && row.nextRafMs > interactions.budgetMs) interactions.overBudget++;
	}
	function finish(summary) {
		const passed = summary.failures === 0 && summary.samples === interactions.samples + documentLoads.samples &&
			interactions.unconfirmed === 0 && documentLoads.unconfirmed === 0 && interactions.overBudget === 0;
		return { ...summary, interactions, documentLoads, passed };
	}
	return { add, finish };
}
module.exports = { createPerfSummary };
