import { invalidateConnectionCatalogCache, modelCatalogHttp, refreshConnectionCatalog, refreshModelCatalog } from "@/src/server";
import type { ModelCatalogHttpRefreshResponse } from "@/src/core";

const headers = { "Cache-Control": "no-store" };

/**
 * The model picker's data (model-control wave): pi-ai's configured-provider
 * catalog as client-safe DTOs — id/name/cost/context/modality plus each
 * model's supported thinking levels. Uses TTL/SWR caching for remote
 * subscription catalog refreshes (`?refresh=1` bypasses cache).
 */
export async function GET(req?: Request) {
	const force = req ? new URL(req.url).searchParams.get("refresh") === "1" : false;
	// This response already refreshes its catalog readers. Still publish connection
	// status/authority changes, but don't invalidate the read that requested them.
	await refreshConnectionCatalog(undefined, { force, notifyCatalogReaders: false });
	return Response.json(modelCatalogHttp(), { headers });
}

/** Only this explicit action may contact pi.dev. The API Proxy guards it. */
export async function POST() {
	let outcome;
	try { outcome = await refreshModelCatalog(); }
	catch { return Response.json({ error: "Model catalog refresh failed" }, { status: 502, headers }); }
	invalidateConnectionCatalogCache();
	return Response.json({ outcome, catalog: modelCatalogHttp() } satisfies ModelCatalogHttpRefreshResponse, { headers });
}
