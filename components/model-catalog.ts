"use client";

import { useCallback, useSyncExternalStore } from "react";
import type { ModelCatalogRefreshResponse, ModelCatalogResponse } from "@/src/core";
import { onSettingsSaved } from "@/components/settings-signal";
import { getSwrData, invalidateSwr, setSwrData, SWR_KEYS } from "@/components/client-swr";

// Shared stale-while-revalidate catalog. Metadata refreshes retain the last
// good snapshot (hydrated from bounded sessionStorage across reloads);
// connection changes clear selectable models immediately.
let catalogCache: ModelCatalogResponse | undefined;
let catalogError = false;
let catalogInflight: Promise<void> | undefined;
let catalogGeneration = 0;
let stopCatalogSignals: (() => void) | undefined;
const catalogReaders = new Set<() => void>();
const publishCatalog = () => { for (const reader of catalogReaders) reader(); };

function readCachedCatalog(): ModelCatalogResponse | undefined {
	if (catalogCache !== undefined) return catalogCache;
	const persisted = getSwrData<ModelCatalogResponse>(SWR_KEYS.models);
	if (persisted) catalogCache = persisted;
	return catalogCache;
}

function fetchCatalog(revalidate = false): void {
	if (revalidate) { catalogGeneration++; catalogInflight = undefined; }
	if (catalogInflight) return;
	const generation = catalogGeneration;
	catalogError = false;
	publishCatalog();
	catalogInflight = fetch("/api/models")
		.then((r) => { if (!r.ok) throw new Error(`catalog request failed: ${r.status}`); return r.json() as Promise<ModelCatalogResponse>; })
		.then((c) => {
			if (generation === catalogGeneration) {
				catalogCache = c;
				catalogError = false;
				setSwrData(SWR_KEYS.models, c, { persist: true });
				publishCatalog();
			}
		})
		.catch(() => {
			if (generation === catalogGeneration) { catalogError = true; publishCatalog(); }
		})
		.finally(() => { if (generation === catalogGeneration) catalogInflight = undefined; });
}

/** Explicit settings action, separate from ordinary reads/rereads. */
export async function refreshRemoteModelCatalog() {
	const generation = catalogGeneration;
	const response = await fetch("/api/models", { method: "POST" });
	if (!response.ok) throw new Error("Model catalog refresh failed");
	const { outcome, catalog } = await response.json() as ModelCatalogRefreshResponse;
	if (generation === catalogGeneration) {
		catalogGeneration++;
		catalogInflight = undefined;
		catalogCache = catalog;
		catalogError = false;
		setSwrData(SWR_KEYS.models, catalog, { persist: true });
		publishCatalog();
	} else {
		// A settings/connection change superseded this response. Re-read the
		// local catalog instead of reviving a stale selection or connection.
		fetchCatalog(true);
	}
	return outcome;
}

function subscribeCatalog(read: () => void) {
	const first = catalogReaders.size === 0;
	catalogReaders.add(read);
	if (first) {
		stopCatalogSignals = onSettingsSaved((section) => {
			if (section === "keys" || section === "claudeCode") {
				catalogGeneration++; catalogInflight = undefined; catalogCache = undefined;
				invalidateSwr(SWR_KEYS.models);
				fetchCatalog();
			} else if (section === "models") fetchCatalog(true);
		});
		fetchCatalog(true);
	} else fetchCatalog();
	return () => { catalogReaders.delete(read); if (!catalogReaders.size) { stopCatalogSignals?.(); stopCatalogSignals = undefined; } };
}

type CatalogSnapshot = { catalog: ModelCatalogResponse | undefined; failed: boolean };
const serverSnapshot: CatalogSnapshot = { catalog: undefined, failed: false };
const getServerSnapshot = () => serverSnapshot;
let lastSnapshot = serverSnapshot;
function getSnapshot(): CatalogSnapshot {
	const catalog = readCachedCatalog();
	if (catalog !== lastSnapshot.catalog || catalogError !== lastSnapshot.failed) {
		lastSnapshot = { catalog, failed: catalogError };
	}
	return lastSnapshot;
}

export function useModelCatalog(): CatalogSnapshot & { refresh: () => void } {
	const snapshot = useSyncExternalStore(subscribeCatalog, getSnapshot, getServerSnapshot);
	const refresh = useCallback(() => fetchCatalog(true), []);
	return { ...snapshot, refresh };
}

const PROVIDER_LABELS: Record<string, string> = {
	"openai-codex": "ChatGPT",
	chatgpt: "ChatGPT",
	openai: "OpenAI",
	anthropic: "Anthropic",
	"claude-code": "Claude Code",
	google: "Google",
	openrouter: "OpenRouter",
	xai: "xAI",
	groq: "Groq",
	"github-copilot": "GitHub Copilot",
	custom: "Custom",
};

export function formatProviderName(provider: string): string {
	return PROVIDER_LABELS[provider] ?? provider.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
