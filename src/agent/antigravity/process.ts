import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { externalCliEnv } from "../../core/auth-env.ts";
import { AntigravityError, antigravityErrorCode, cliError, interrupted } from "./errors.ts";
import { AGENT_NAME, createProfile } from "./profile.ts";
import type { AcpMcpServer } from "./session.ts";

const run = promisify(execFile);
export const SETUP_TIMEOUT_MS = 30_000;
type JsonRecord = Record<string, unknown>;
export function record(value: unknown): JsonRecord {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
}

async function findBinary(): Promise<string> {
	const override = process.env.LH_ANTIGRAVITY_BIN;
	const name = process.platform === "win32" ? "agy.exe" : "agy";
	const dirs = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
	const candidates = override !== undefined ? [override] : dirs.filter(isAbsolute).map(dir => join(dir, name));
	for (const candidate of candidates) {
		if (!isAbsolute(candidate)) continue;
		try {
			await access(candidate, constants.X_OK);
			if ((await stat(candidate)).isFile()) return candidate;
		} catch { /* try the next installation */ }
	}
	throw new AntigravityError("cli_missing");
}

function cliEnvironment(): NodeJS.ProcessEnv {
	const inherited = externalCliEnv();
	const env: NodeJS.ProcessEnv = { NODE_ENV: inherited.NODE_ENV };
	for (const name of ["HOME", "USER", "LOGNAME", "USERPROFILE", "SystemRoot", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "DISPLAY", "WAYLAND_DISPLAY"]) {
		if (inherited[name] !== undefined) env[name] = inherited[name];
	}
	env.PATH = (inherited.PATH ?? "").split(delimiter).filter(isAbsolute).join(delimiter);
	return env;
}

type Pending = {
	resolve(value: JsonRecord): void;
	reject(error: Error): void;
	timer?: NodeJS.Timeout;
};

export class AcpProcess {
	readonly cwd: string;
	private readonly child: ChildProcessWithoutNullStreams;
	private readonly pending = new Map<number, Pending>();
	private nextId = 1;
	private closed?: Promise<void>;
	private ended = false;
	private processExit: Promise<void>;
	private failure?: AntigravityError;
	private readonly lifetime = new AbortController();
	onRequest?: (method: string, params: JsonRecord) => unknown;
	onNotification?: (method: string, params: JsonRecord) => void;

	private constructor(private readonly root: string, readonly marker: string, cwd: string, binary: string, args: string[], env: NodeJS.ProcessEnv) {
		this.cwd = cwd;
		this.child = spawn(binary, args, { cwd, env, stdio: "pipe", detached: process.platform !== "win32", windowsHide: true });
		// Workers inherit the process group and may still hold stdio after the front process exits.
		this.processExit = new Promise(resolve => {
			const finish = () => { this.ended = true; this.fail(new AntigravityError("unavailable")); resolve(); };
			this.child.once("exit", finish);
			this.child.once("error", finish);
		});
		this.child.stdin.on("error", () => this.fail(new AntigravityError("unavailable")));
		this.child.stderr.resume();
		const lines = createInterface({ input: this.child.stdout });
		lines.on("error", () => this.fail(new AntigravityError("unavailable")));
		lines.on("line", line => {
			try { this.receive(record(JSON.parse(line))); }
			catch { this.fail(new AntigravityError("incompatible")); }
		});
	}

	static async open(signal?: AbortSignal, timeoutMs = SETUP_TIMEOUT_MS, toolNames: string[] = [], mcpServers: readonly AcpMcpServer[] = []): Promise<AcpProcess> {
		if (signal?.aborted) throw interrupted(signal);
		const binary = await findBinary();
		const root = await mkdtemp(join(tmpdir(), "learnharness-agy-"));
		try {
			const env = cliEnvironment();
			const { cwd, geminiDir, profileHome, marker } = await createProfile(root, toolNames, mcpServers);
			const probe = { cwd, env, timeout: timeoutMs, maxBuffer: 128 * 1024, signal, windowsHide: true };
			const rootHelp = await run(binary, ["--help"], probe);
			if (!/^\s*acp\s+\S/m.test(rootHelp.stdout + rootHelp.stderr)) throw new AntigravityError("acp_unsupported");
			const acpHelp = await run(binary, ["acp", "--help"], probe);
			const flags = acpHelp.stdout + acpHelp.stderr;
			if (!flags.includes("agy acp") || !["--sandbox", "--agent", "--gemini-dir", "--process-per-session", "--include-default-customizations"].every(flag => flags.includes(flag))) {
				throw new AntigravityError("acp_unsupported");
			}
			const agents = await run(binary, ["agents"], { ...probe, env: { ...env, HOME: profileHome, USERPROFILE: profileHome } });
			if (!agents.stdout.split(/\r?\n/).some(line => line.trim() === AGENT_NAME)) throw new AntigravityError("incompatible");
			if (signal?.aborted) throw interrupted(signal);
			return new AcpProcess(root, marker, cwd, binary, [
				"acp", "--sandbox", "--gemini-dir", geminiDir, "--agent", AGENT_NAME,
				"--include-default-customizations=false", "--process-per-session",
				"--disable-telemetry", "--log-file", join(root, "acp.log"),
			], env);
		} catch (error) {
			await rm(root, { recursive: true, force: true });
			if (signal?.aborted) throw interrupted(signal);
			if (antigravityErrorCode(error)) throw error;
			throw new AntigravityError(record(error).killed ? "timeout" : "acp_unsupported");
		}
	}

	private receive(message: JsonRecord): void {
		if (this.failure) return;
		if (message.jsonrpc !== "2.0") throw new AntigravityError("incompatible");
		if (typeof message.method === "string") {
			const params = record(message.params);
			if (message.id === undefined) this.onNotification?.(message.method, params);
			else {
				const result = this.onRequest?.(message.method, params);
				this.write(result !== undefined ? { id: message.id, result } : { id: message.id, error: { code: -32601, message: "Unsupported client method" } });
			}
			return;
		}
		if (typeof message.id !== "number") return;
		const call = this.pending.get(message.id);
		if (!call) return;
		clearTimeout(call.timer);
		this.pending.delete(message.id);
		if (message.error !== undefined) {
			const error = record(message.error);
			call.reject(cliError(error.code, error.message));
		} else if ("result" in message) call.resolve(record(message.result));
		else call.reject(new AntigravityError("incompatible"));
	}

	private write(message: JsonRecord): void {
		this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
	}

	request(method: string, params: JsonRecord, timeoutMs = SETUP_TIMEOUT_MS): Promise<JsonRecord> {
		if (this.failure) return Promise.reject(this.failure);
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = timeoutMs > 0 ? setTimeout(() => this.fail(new AntigravityError("timeout")), timeoutMs) : undefined;
			this.pending.set(id, { resolve, reject, timer });
			try { this.write({ id, method, params }); }
			catch { this.fail(new AntigravityError("unavailable")); }
		});
	}

	notify(method: string, params: JsonRecord): void {
		if (!this.failure) this.write({ method, params });
	}

	private fail(error: AntigravityError): void {
		if (this.failure) return;
		this.failure = error;
		this.lifetime.abort(error);
		for (const wait of this.pending.values()) {
			clearTimeout(wait.timer);
			wait.reject(error);
		}
		this.pending.clear();
		void this.close().catch(() => {});
	}

	abort(error = new AntigravityError("aborted")): void { this.fail(error); }

	get signal(): AbortSignal { return this.lifetime.signal; }

	rejectProfile(): void {
		this.fail(new AntigravityError("incompatible"));
	}

	close(): Promise<void> {
		return this.closed ??= this.stop();
	}

	private async stop(): Promise<void> {
		this.child.stdin.end();
		const pid = this.child.pid;
		if (pid !== undefined && process.platform !== "win32") {
			try { process.kill(-pid, "SIGTERM"); } catch { /* process group has exited */ }
			await Promise.race([this.processExit, new Promise<void>(resolve => setTimeout(resolve, 250))]);
			try { process.kill(-pid, "SIGKILL"); } catch { /* process group has exited */ }
		} else if (pid !== undefined && !this.ended) {
			try { await run("taskkill.exe", ["/pid", String(pid), "/T", "/F"], { timeout: 1500, windowsHide: true }); }
			catch { this.child.kill(); }
		}
		await this.processExit;
		await rm(this.root, { recursive: true, force: true });
	}
}
