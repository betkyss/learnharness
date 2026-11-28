import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { AdmissionScope } from "./subscription-request-cycle.ts";

interface AntigravityConnection {
	models(): readonly Model<Api>[];
	connected(): boolean;
	backgroundAllowed(): boolean;
	authRequired(): void;
}

// Route handlers may import separate module instances. Connection changes must
// reach requests and queued jobs owned by any handler in this server process.
const stateKey = Symbol.for("lh.antigravity.admission");
interface AdmissionState {
	source?: AntigravityConnection;
	epoch: number;
	listeners: Set<() => void>;
}
const root = globalThis as typeof globalThis & { [stateKey]?: AdmissionState };
const state = root[stateKey] ??= { epoch: 0, listeners: new Set<() => void>() };

export function configureAntigravityConnection(source: AntigravityConnection): void {
	state.source = source;
}

export function antigravityConnected(): boolean {
	return state.source?.connected() === true;
}

export function antigravityBackgroundAllowed(): boolean {
	return antigravityConnected() && state.source?.backgroundAllowed() === true;
}

export function antigravityModel(id: string): Model<Api> | undefined {
	return antigravityConnected() ? state.source?.models().find((model) => model.id === id) : undefined;
}

export function notifyAntigravityConnectionChange(connectionReplaced = false): void {
	if (connectionReplaced) state.epoch++;
	for (const listener of state.listeners) listener();
}

export function onAntigravityChange(listener: () => void): () => void {
	state.listeners.add(listener);
	return () => { state.listeners.delete(listener); };
}

export function antigravityScope(selectedModelId: string): AdmissionScope {
	// The official CLI owns the Google account. This identifier represents
	// the app connection only and carries no account/profile information.
	return { selectedModelId, accountId: ANTIGRAVITY_PROVIDER, epoch: state.epoch, authorityRevision: 0 };
}

export function antigravityScopeCurrent(scope: AdmissionScope): boolean {
	return scope.accountId === ANTIGRAVITY_PROVIDER && state.epoch === scope.epoch && !!antigravityModel(scope.selectedModelId);
}

export function reportAntigravityAuthRequired(scope: AdmissionScope): void {
	if (antigravityScopeCurrent(scope)) state.source?.authRequired();
}
