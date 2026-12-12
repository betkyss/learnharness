"use client";

import { useCallback, useSyncExternalStore } from "react";
import { AUTH_PROVIDER_KEYS, NATIVE_SUBSCRIPTIONS } from "@/src/core";
import type { CatalogProvider, ModelCatalogEntry, ModelCatalogHttpRefreshResponse, ModelCatalogHttpResponse, ModelCatalogRefreshOutcome } from "@/src/core";
import { onSettingsSaved } from "@/components/settings-signal";
import { getSwrData, invalidateSwr, setSwrData, SWR_KEYS } from "@/components/client-swr";

export const MODEL_CATALOG_LOAD_ERROR = "Model catalog could not be loaded. Check the connection and retry.";

// Shared stale-while-revalidate catalog. Metadata refreshes retain the last
// good snapshot (hydrated from bounded sessionStorage across reloads);
// connection changes clear selectable models immediately.
let catalogCache: ModelCatalogHttpResponse | undefined;
let catalogError = false;
let catalogInflight: Promise<void> | undefined;
let catalogGeneration = 0;
let stopCatalogSignals: (() => void) | undefined;
let remoteRefreshes = 0;
const catalogReaders = new Set<() => void>();
const publishCatalog = () => { for (const reader of catalogReaders) reader(); };

function readCachedCatalog(): ModelCatalogHttpResponse | undefined {
	if (catalogCache !== undefined) return catalogCache;
	const persisted = getSwrData<ModelCatalogHttpResponse>(SWR_KEYS.models);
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
		.then((r) => { if (!r.ok) throw new Error(`catalog request failed: ${r.status}`); return r.json() as Promise<ModelCatalogHttpResponse>; })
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
		.finally(() => {
			if (generation !== catalogGeneration) return;
			catalogInflight = undefined;
			syncCatalogSignals();
		});
	syncCatalogSignals();
}

/** Status copy for the explicit pi.dev refresh, shared by the Agent
 *  settings row and the model menu's no-match state. */
export const CATALOG_REFRESH_MESSAGES: Record<ModelCatalogRefreshOutcome | "pending" | "failed", string> = {
	pending: "Refreshing…",
	updated: "Model catalog updated.",
	unchanged: "No catalog changes found.",
	"no-providers": "No configured providers support catalog refresh.",
	failed: "Could not refresh. Your current catalog is still available.",
};

/** Explicit user action (Agent settings row or the model menu's no-match
 *  state), separate from ordinary reads/rereads. */
export async function refreshRemoteModelCatalog() {
	const generation = catalogGeneration;
	remoteRefreshes++;
	syncCatalogSignals();
	try {
		const response = await fetch("/api/models", { method: "POST" });
		if (!response.ok) throw new Error("Model catalog refresh failed");
		const { outcome, catalog } = await response.json() as ModelCatalogHttpRefreshResponse;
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
	} finally {
		remoteRefreshes--;
		syncCatalogSignals();
	}
}

function syncCatalogSignals() {
	// Requests can publish to shared SWR after the initiating menu closes.
	// Keep invalidation active while a refresh or its reconciliation GET is in flight.
	if (catalogReaders.size || catalogInflight || remoteRefreshes) {
		stopCatalogSignals ??= onSettingsSaved((section) => {
			if (section === "keys" || section === "claudeCode") {
				catalogGeneration++; catalogInflight = undefined; catalogCache = undefined;
				invalidateSwr(SWR_KEYS.models);
				fetchCatalog();
			} else if (section === "models") fetchCatalog(true);
		});
	} else {
		stopCatalogSignals?.();
		stopCatalogSignals = undefined;
	}
}

function subscribeCatalog(read: () => void) {
	const first = catalogReaders.size === 0;
	catalogReaders.add(read);
	syncCatalogSignals();
	fetchCatalog(first);
	return () => { catalogReaders.delete(read); syncCatalogSignals(); };
}

type CatalogSnapshot = { catalog: ModelCatalogHttpResponse | undefined; failed: boolean };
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

/** A saved identity can outlive its connection. Older catalog snapshots
 * without provider flags already contain only selectable models. */
export function connectedModelEntry(
	catalog: { models: readonly ModelCatalogEntry[]; providers?: readonly Pick<CatalogProvider, "id" | "keyPresent">[] } | undefined,
	selection: Pick<ModelCatalogEntry, "provider" | "id"> | null | undefined,
): ModelCatalogEntry | undefined {
	if (!catalog || !selection) return undefined;
	if (catalog.providers && !catalog.providers.some(provider => provider.id === selection.provider && provider.keyPresent)) return undefined;
	return catalog.models.find(model => model.provider === selection.provider && model.id === selection.id);
}

const PROVIDER_LABELS: Record<string, string> = {
	...Object.fromEntries(AUTH_PROVIDER_KEYS.map(p => [p.id, p.label])),
	...Object.fromEntries(NATIVE_SUBSCRIPTIONS.map(p => [p.logicalId, `${p.label} (subscription)`])),
	"openai-codex": "ChatGPT",
	chatgpt: "ChatGPT",
	"claude-code": "Claude Code",
	"github-copilot": "GitHub Copilot",
	custom: "Custom",
};

export function formatProviderName(provider: string): string {
	return PROVIDER_LABELS[provider] ?? provider.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
