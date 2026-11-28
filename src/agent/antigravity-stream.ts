import type { Api, ModelThinkingLevel, SimpleStreamOptions, StreamFunction } from "@earendil-works/pi-ai";
import { lazyStream } from "@earendil-works/pi-ai/api/lazy";
import { antigravityBackgroundAllowed, antigravityScope, antigravityScopeCurrent, onAntigravityChange, reportAntigravityAuthRequired } from "./antigravity-admission.ts";
import { antigravityErrorCode } from "./antigravity/errors.ts";
import { markUnadmittedUsage, type SubscriptionDispatchLifecycle } from "./subscription-request-cycle.ts";

/** Consent and lesson visibility are evaluated again immediately before ACP
 * receives the prompt or tool result. Starting the CLI is not a model call. */
export function admittedAntigravityStream(background: () => boolean, level: ModelThinkingLevel, lifecycle?: SubscriptionDispatchLifecycle): StreamFunction<Api, SimpleStreamOptions> {
	return (model, context, options) => {
		const scope = antigravityScope(model.id);
		const automatic = background();
		const controller = new AbortController();
		const signal = options?.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
		const current = () => antigravityScopeCurrent(scope);
		const permitted = () => !automatic || antigravityBackgroundAllowed();
		const unsubscribe = onAntigravityChange(() => {
			if (!current() || !permitted()) controller.abort();
		});
		let dispatched = false;
		const check = () => {
			if (!current()) throw new Error("Antigravity is disconnected or the selected model changed. Check Settings → Providers.");
			if (!permitted()) throw new Error("Antigravity background use is off. Enable it in Settings → Providers.");
			signal.throwIfAborted();
		};
		return lazyStream(model, async () => {
			lifecycle?.captured(scope);
			check();
			const { streamAntigravity } = await import("./antigravity/stream.ts");
			check();
			const reasoning = level === "off" && model.thinkingLevelMap?.off !== "off" ? undefined : level;
			return streamAntigravity(model, context, { ...options, signal, reasoning }, () => {
				check();
				lifecycle?.beforeDispatch(scope);
				dispatched = true;
			}, { workerSignal: options?.signal, consentSignal: controller.signal, release: unsubscribe });
		}, {
			onEvent(event) {
				if (event.type !== "error") return;
				if (antigravityErrorCode(event.error) === "auth_required") reportAntigravityAuthRequired(scope);
				if (!dispatched) {
					markUnadmittedUsage(event.error.usage);
					const kind = options?.signal?.aborted || !current() ? "all" : !permitted() ? "background" : "other";
					lifecycle?.noDispatch(kind);
				}
			},
			// A live MCP call keeps the subscription until its result, timeout or
			// cancellation. Only the transport knows when that continuation ends.
			onResult: (result) => { if (result?.stopReason !== "toolUse") unsubscribe(); },
		}, signal);
	};
}
