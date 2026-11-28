import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { chatGPTBackgroundAllowed, chatGPTConnected, chatGPTModel, chatGPTScopeCurrent, onChatGPTChange } from "./chatgpt-bridge.ts";
import { nativeSubscriptionId, nativeSubscriptionConnected, nativeSubscriptionModel, nativeSubscriptionBackgroundAllowed, nativeAdmissionCurrent, onNativeSubscriptionChange } from "./subscription-bridge.ts";
import type { AdmissionScope } from "./subscription-request-cycle.ts";
import { antigravityBackgroundAllowed, antigravityConnected, antigravityModel, antigravityScopeCurrent, onAntigravityChange } from "./antigravity-admission.ts";

export function isSubscriptionProvider(provider: string | undefined): boolean { return provider === "chatgpt" || provider === ANTIGRAVITY_PROVIDER || !!(provider && nativeSubscriptionId(provider)); }
export function subscriptionModel(provider: string, id: string) {
	if (provider === ANTIGRAVITY_PROVIDER) return antigravityModel(id);
	if (provider === "chatgpt") return chatGPTModel(id);
	return nativeSubscriptionModel(provider, id);
}
export function subscriptionConnected(provider: string): boolean {
	if (provider === ANTIGRAVITY_PROVIDER) return antigravityConnected();
	if (provider === "chatgpt") return chatGPTConnected();
	const native = nativeSubscriptionId(provider); return !!native && nativeSubscriptionConnected(native);
}
/** Ordinary API connections have no subscription background-consent gate. */
export function connectionBackgroundAllowed(provider: string | undefined): boolean {
	if (provider === ANTIGRAVITY_PROVIDER) return antigravityBackgroundAllowed();
	if (provider === "chatgpt") return chatGPTBackgroundAllowed();
	const native = provider ? nativeSubscriptionId(provider) : undefined;
	return native ? nativeSubscriptionBackgroundAllowed(native) : true;
}
export function connectionScopeCurrent(provider: string, scope: AdmissionScope): boolean {
	if (provider === ANTIGRAVITY_PROVIDER) return antigravityScopeCurrent(scope);
	if (provider === "chatgpt") return chatGPTScopeCurrent(scope);
	const native = nativeSubscriptionId(provider); return !!native && nativeAdmissionCurrent(native, scope);
}
export function onSubscriptionChange(listener: () => void): () => void {
	const stopChatGPT = onChatGPTChange(listener), stopNative = onNativeSubscriptionChange(listener);
	const stopAntigravity = onAntigravityChange(listener);
	return () => { stopChatGPT(); stopNative(); stopAntigravity(); };
}
