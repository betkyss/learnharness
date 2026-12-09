import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { computeDepsHashes, ensureDeps } from "../scripts/ensure-deps.mjs";

function withFixture(run: (root: string) => void) {
	const root = mkdtempSync(path.join(tmpdir(), "lh-ensure-deps-"));
	try {
		writeFileSync(path.join(root, "package-lock.json"), '{"lockfileVersion":3,"packages":{}}');
		mkdirSync(path.join(root, "plugins", "alpha"), { recursive: true });
		writeFileSync(path.join(root, "plugins", "alpha", "package.json"), "{}");
		writeFileSync(path.join(root, "plugins", "alpha", "package-lock.json"), '{"lockfileVersion":3}');
		run(root);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

test("ensureDeps installs root and plugins when marker is missing, then skips when lockfiles are unchanged", () => {
	withFixture((root) => {
		const calls: { args: string[]; cwd: string }[] = [];
		const run = (args: string[], cwd: string) => {
			calls.push({ args, cwd });
			mkdirSync(path.join(root, "node_modules"), { recursive: true });
		};

		const first = ensureDeps(root, { run, env: {} });
		assert.deepEqual(first, { rootInstalled: true, pluginsInstalled: true, skipped: false });
		assert.deepEqual(calls, [
			{ args: ["install", "--no-audit", "--no-fund"], cwd: root },
			{ args: ["run", "plugins:setup"], cwd: root },
		]);

		calls.length = 0;
		const second = ensureDeps(root, { run, env: {} });
		assert.deepEqual(second, { rootInstalled: false, pluginsInstalled: false, skipped: false });
		assert.deepEqual(calls, []);
	});
});

test("ensureDeps reinstalls only root when only root package-lock.json changes", () => {
	withFixture((root) => {
		const calls: string[][] = [];
		const run = (args: string[]) => {
			calls.push(args);
			mkdirSync(path.join(root, "node_modules"), { recursive: true });
		};

		ensureDeps(root, { run, env: {} });
		calls.length = 0;

		writeFileSync(path.join(root, "package-lock.json"), '{"lockfileVersion":3,"packages":{"sherpa":{}}}');
		const res = ensureDeps(root, { run, env: {} });
		assert.deepEqual(res, { rootInstalled: true, pluginsInstalled: false, skipped: false });
		assert.deepEqual(calls, [["install", "--no-audit", "--no-fund"]]);
	});
});

test("ensureDeps reinstalls only plugins when only a plugin lockfile changes", () => {
	withFixture((root) => {
		const calls: string[][] = [];
		const run = (args: string[]) => {
			calls.push(args);
			mkdirSync(path.join(root, "node_modules"), { recursive: true });
		};

		ensureDeps(root, { run, env: {} });
		calls.length = 0;

		writeFileSync(path.join(root, "plugins", "alpha", "package-lock.json"), '{"lockfileVersion":3,"v":2}');
		const res = ensureDeps(root, { run, env: {} });
		assert.deepEqual(res, { rootInstalled: false, pluginsInstalled: true, skipped: false });
		assert.deepEqual(calls, [["run", "plugins:setup"]]);
	});
});

test("ensureDeps skips in CI or when LH_SKIP_ENSURE_DEPS=1", () => {
	withFixture((root) => {
		const calls: unknown[] = [];
		const run = (...args: unknown[]) => { calls.push(args); };

		assert.deepEqual(ensureDeps(root, { run, env: { CI: "true" } }), {
			rootInstalled: false,
			pluginsInstalled: false,
			skipped: true,
		});
		assert.deepEqual(ensureDeps(root, { run, env: { LH_SKIP_ENSURE_DEPS: "1" } }), {
			rootInstalled: false,
			pluginsInstalled: false,
			skipped: true,
		});
		assert.deepEqual(calls, []);
	});
});

test("package.json wires prebuild to scripts/ensure-deps.mjs and hashes are deterministic", () => {
	const root = path.resolve(import.meta.dirname, "..");
	const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
	assert.equal(pkg.scripts.prebuild, "node scripts/ensure-deps.mjs");
	const h1 = computeDepsHashes(root);
	const h2 = computeDepsHashes(root);
	assert.deepEqual(h1, h2);
	assert.ok(typeof h1.rootHash === "string" && h1.rootHash.length === 64);
});
