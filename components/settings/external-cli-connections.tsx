"use client";

import { ClaudeCodeInstallationStatus } from "./claude-code-status";
import { AntigravityConnection } from "./antigravity-connection";

export function ExternalCliConnections() {
	return <div className="flex flex-col gap-2">
		<ClaudeCodeInstallationStatus />
		<AntigravityConnection />
	</div>;
}
