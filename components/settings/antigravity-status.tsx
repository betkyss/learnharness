"use client";

import { ANTIGRAVITY_MINIMUM_VERSION, type AntigravityStatus } from "@/src/core";

export function antigravityStatusLabel(status: AntigravityStatus | null): string {
	switch (status?.state) {
		case "not-found": return "Not found";
		case "meets-minimum": return `Version ${status.version} · ${status.modelCount === undefined ? "meets minimum" : `${status.modelCount} ${status.modelCount === 1 ? "model" : "models"} discovered`}`;
		case "update-required": return `Version ${status.version} · update required`;
		default: return "Version could not be checked";
	}
}

export function AntigravitySetup() {
	return <>
		<p className="text-xs leading-relaxed text-muted-foreground"><strong className="font-medium">Install and sign in to Antigravity CLI (agy) in your terminal, then select a model in Models.</strong> LearnHarness starts it on demand; no background process required.</p>
		<p className="text-xs leading-relaxed text-muted-foreground">Checks version and discovers models without inference—not a guarantee of quota or successful inference. Antigravity controls billing. Requires v{ANTIGRAVITY_MINIMUM_VERSION}+. <a href="https://antigravity.google/docs/getting-started" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">Setup ↗</a></p>
		<p className="text-xs leading-relaxed text-muted-foreground">Antigravity uses its native tool permissions. Actions already allowed by the CLI may not request LearnHarness approval.</p>
	</>;
}
