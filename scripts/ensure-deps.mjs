/** Ensure root and source-plugin dependencies match their lockfiles before building.
 * Invoked automatically via `prebuild` (skipped in CI or when LH_SKIP_ENSURE_DEPS=1). */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const MARKER_RELATIVE = path.join("node_modules", ".lh-deps-hash");

function runNpm(args, cwd) {
	const npm = process.env.npm_execpath;
	const result = npm
		? spawnSync(process.execPath, [npm, ...args], { cwd, stdio: "inherit" })
		: spawnSync("npm", args, { cwd, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(`npm ${args.join(" ")} failed (${result.signal ?? result.status})`);
	}
}

export function computeDepsHashes(root) {
	const rootLock = path.join(root, "package-lock.json");
	const rootHash = existsSync(rootLock)
		? createHash("sha256").update(readFileSync(rootLock)).digest("hex")
		: null;

	const pluginsHashObj = createHash("sha256");
	const pluginsDir = path.join(root, "plugins");
	let hasPluginLocks = false;
	if (existsSync(pluginsDir)) {
		const entries = readdirSync(pluginsDir, { withFileTypes: true })
			.filter(entry => entry.isDirectory())
			.map(entry => entry.name)
			.sort();
		for (const name of entries) {
			const dir = path.join(pluginsDir, name);
			const lock = path.join(dir, "package-lock.json");
			if (!existsSync(path.join(dir, "package.json")) || !existsSync(lock)) continue;
			hasPluginLocks = true;
			pluginsHashObj.update(`${name}\0`);
			pluginsHashObj.update(readFileSync(lock));
			pluginsHashObj.update("\0");
		}
	}

	return {
		rootHash,
		pluginsHash: hasPluginLocks ? pluginsHashObj.digest("hex") : null,
	};
}

function readMarker(markerPath) {
	if (!existsSync(markerPath)) return null;
	try {
		const parsed = JSON.parse(readFileSync(markerPath, "utf8"));
		if (parsed && typeof parsed === "object") {
			return {
				rootHash: typeof parsed.rootHash === "string" ? parsed.rootHash : null,
				pluginsHash: typeof parsed.pluginsHash === "string" ? parsed.pluginsHash : null,
			};
		}
	} catch {
		return null;
	}
	return null;
}

/**
 * @param {string} root
 * @param {{ run?: (args: string[], cwd: string) => void; env?: Record<string, string | undefined> }} [options]
 */
export function ensureDeps(root, { run = runNpm, env = process.env } = {}) {
	if (env.LH_SKIP_ENSURE_DEPS === "1" || env.CI === "true" || env.CI === "1") {
		return { rootInstalled: false, pluginsInstalled: false, skipped: true };
	}

	const { rootHash, pluginsHash } = computeDepsHashes(root);
	const markerPath = path.join(root, MARKER_RELATIVE);
	const prev = readMarker(markerPath);

	const needRoot = rootHash !== null && (!existsSync(path.join(root, "node_modules")) || prev?.rootHash !== rootHash);
	const needPlugins = pluginsHash !== null && prev?.pluginsHash !== pluginsHash;

	if (!needRoot && !needPlugins) {
		return { rootInstalled: false, pluginsInstalled: false, skipped: false };
	}

	if (needRoot) {
		console.log("[ensure-deps] package-lock.json changed or node_modules out of sync — running npm install");
		run(["install", "--no-audit", "--no-fund"], root);
	}
	if (needPlugins) {
		console.log("[ensure-deps] plugin lockfiles changed — running npm run plugins:setup");
		run(["run", "plugins:setup"], root);
	}

	mkdirSync(path.dirname(markerPath), { recursive: true });
	writeFileSync(markerPath, `${JSON.stringify({ rootHash, pluginsHash })}\n`, "utf8");
	return { rootInstalled: needRoot, pluginsInstalled: needPlugins, skipped: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		ensureDeps(path.resolve(import.meta.dirname, ".."));
	} catch (error) {
		console.error("[ensure-deps]", error);
		process.exitCode = 1;
	}
}
