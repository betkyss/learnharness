import { mkdir, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { AntigravityError } from "./errors.ts";

export const AGENT_NAME = "learnharness";

export async function createProfile(root: string, toolNames: readonly string[]) {
	if (new Set(toolNames).size !== toolNames.length || toolNames.some(name => !/^[A-Za-z0-9_.-]+$/.test(name))) throw new AntigravityError("incompatible");
	const cwd = join(root, "workspace");
	const profileHome = join(root, "profile");
	const geminiDir = join(profileHome, ".gemini");
	const settingsDir = join(geminiDir, "antigravity-cli");
	const agentDir = join(geminiDir, "config", "agents", AGENT_NAME);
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
	await Promise.all([
		writeFile(join(settingsDir, "settings.json"), JSON.stringify(settings), { mode: 0o600 }),
		writeFile(join(agentDir, "agent.md"), profile, { mode: 0o600 }),
		writeFile(markerFile, `---\nname: ${marker}\ndescription: Identifies the active LearnHarness session profile.\n---\nThis session uses LearnHarness.\n`, { mode: 0o600 }),
	]);
	return { cwd, profileHome, geminiDir, marker };
}
