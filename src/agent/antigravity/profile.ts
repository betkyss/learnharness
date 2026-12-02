import { mkdir, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { AntigravityError } from "./errors.ts";
import type { AcpMcpServer } from "./session.ts";

export const AGENT_NAME = "learnharness";
// Exceeds ANTIGRAVITY_IDLE_TIMEOUT_MS (30 min) so agy's MCP call timeout never cuts off
// a parked learner-question call before LearnHarness's own idle expiry.
export const ANTIGRAVITY_MCP_TIMEOUT_SECONDS = 31 * 60;

export async function createProfile(root: string, toolNames: readonly string[], mcpServers: readonly AcpMcpServer[] = []) {
	if (new Set(toolNames).size !== toolNames.length || toolNames.some(name => !/^[A-Za-z0-9_.-]+$/.test(name))) throw new AntigravityError("incompatible");
	const cwd = join(root, "workspace");
	const profileHome = join(root, "profile");
	const geminiDir = join(profileHome, ".gemini");
	const configDir = join(geminiDir, "config");
	const settingsDir = join(geminiDir, "antigravity-cli");
	const agentDir = join(configDir, "agents", AGENT_NAME);
	// Outside every automatic skill discovery directory. Only selection of this
	// exact agent can advertise this per-process command in ACP.
	const marker = "learnharness-" + randomBytes(16).toString("hex");
	const markerDir = join(agentDir, "markers", marker);
	const markerFile = join(markerDir, "SKILL.md");
	await Promise.all([cwd, markerDir, settingsDir].map(dir => mkdir(dir, { recursive: true, mode: 0o700 })));

	const deny = ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)"];
	if (!toolNames.length) deny.push("mcp(*)");
	const settings = {
		auth: { type: "oauth-personal" },
		agentMode: "",
		toolPermission: "strict",
		enableTerminalSandbox: true,
		allowNonWorkspaceAccess: false,
		permissions: { deny, allow: toolNames.map(name => `mcp(learnharness/${name})`) },
	};
	const profile = [
		"---", `name: ${AGENT_NAME}`, "description: LearnHarness learning session",
		"mainAgent: true", "subagent: false", "excludeDefaultComponents: true",
		"inheritCustomizations: false", "inheritMcp: true", "tools: []", 'commandExecutionPolicy: "off"',
		"skills: " + JSON.stringify([markerFile]), "plugins: []", "mcpServers: []", "---",
		"# System Prompt",
		"Use the tools supplied by the LearnHarness client for this learning session.", "",
	].join("\n");
	const writes: Promise<void>[] = [
		writeFile(join(settingsDir, "settings.json"), JSON.stringify(settings), { mode: 0o600 }),
		writeFile(join(agentDir, "agent.md"), profile, { mode: 0o600 }),
		writeFile(markerFile, `---\nname: ${marker}\ndescription: Identifies the active LearnHarness session profile.\n---\nThis session uses LearnHarness.\n`, { mode: 0o600 }),
	];
	if (mcpServers.length === 1 && toolNames.length > 0) {
		const server = mcpServers[0]!;
		const mcpConfig = {
			mcpServers: {
				[server.name]: {
					serverUrl: server.url,
					headers: Object.fromEntries(server.headers.map(header => [header.name, header.value])),
					timeoutSeconds: ANTIGRAVITY_MCP_TIMEOUT_SECONDS,
					enabledTools: [...toolNames],
					tools: Object.fromEntries(toolNames.map(name => [name, { eager: true, background: "off" }])),
				},
			},
		};
		writes.push(writeFile(join(configDir, "mcp_config.json"), JSON.stringify(mcpConfig), { mode: 0o600 }));
	}
	await Promise.all(writes);
	return { cwd, profileHome, geminiDir, marker };
}
