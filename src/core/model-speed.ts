/** Subscription processing speed, independent of reasoning effort. */
export const MODEL_SPEEDS = ["standard", "fast", "ultrafast"] as const;
export type ModelSpeed = (typeof MODEL_SPEEDS)[number];
const ULTRAFAST_MODELS = new Set(["gpt-6-astra", "gpt-6.1-sol", "gpt-6.2-astra", "gpt-6.2-sol"]);
export function isModelSpeed(value: unknown): value is ModelSpeed {
 return typeof value === "string" && MODEL_SPEEDS.includes(value as ModelSpeed);
}
export function supportedModelSpeeds(provider: string, id: string): readonly ModelSpeed[] {
 if (provider !== "chatgpt") return [];
 return ULTRAFAST_MODELS.has(id) ? MODEL_SPEEDS : ["standard", "fast"];
}
export function resolveModelSpeed(provider: string, id: string, preference?: ModelSpeed): ModelSpeed | undefined {
 const supported = supportedModelSpeeds(provider, id);
 if (!supported.length) return undefined;
 return preference && supported.includes(preference) ? preference : "standard";
}
export function modelSpeedTier(speed: ModelSpeed): "default" | "priority" | "ultrafast" {
 return speed === "standard" ? "default" : speed === "fast" ? "priority" : "ultrafast";
}
