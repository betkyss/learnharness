import {
	createProvider,
	envApiKeyAuth,
	type Api,
	type Model,
	type Provider,
} from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";

export interface RelayProviderSpec {
	readonly id: string;
	readonly name: string;
	readonly envVar: string;
	readonly openaiBaseUrl: string;
	readonly openaiBaseUrlEnvVar: string;
	readonly anthropicBaseUrl: string;
	readonly anthropicBaseUrlEnvVar: string;
}

export const RELAY_PROVIDER_SPECS: readonly RelayProviderSpec[] = [
	{
		id: "tokendos",
		name: "TokenDos",
		envVar: "TOKENDOS_API_KEY",
		openaiBaseUrl: "https://api.tokendos.com/v1",
		openaiBaseUrlEnvVar: "TOKENDOS_OPENAI_BASE_URL",
		anthropicBaseUrl: "https://api.tokendos.com",
		anthropicBaseUrlEnvVar: "TOKENDOS_ANTHROPIC_BASE_URL",
	},
	{
		id: "codekey",
		name: "CodeKey",
		envVar: "CODEKEY_API_KEY",
		openaiBaseUrl: "https://api.codekey.ai/v1",
		openaiBaseUrlEnvVar: "CODEKEY_OPENAI_BASE_URL",
		anthropicBaseUrl: "https://api.codekey.ai",
		anthropicBaseUrlEnvVar: "CODEKEY_ANTHROPIC_BASE_URL",
	},
] as const;

function resolveBaseUrl(envVar: string, fallback: string): string {
	const raw = process.env[envVar]?.trim();
	const value = raw && raw.length > 0 ? raw : fallback;
	return value.replace(/\/+$/, "");
}

function projectClaudeModels(providerId: string, anthropicBaseUrl: string): Model<"anthropic-messages">[] {
	return getBuiltinModels("anthropic")
		.filter((m): m is Model<"anthropic-messages"> => m.api === "anthropic-messages")
		.map((m) => ({
			...m,
			provider: providerId,
			baseUrl: anthropicBaseUrl,
			compat: {
				...m.compat,
				supportsMessageThreads: false,
			},
		}));
}

function projectOpenAIModels(providerId: string, openaiBaseUrl: string): Model<"openai-responses">[] {
	return getBuiltinModels("openai")
		.filter((m): m is Model<"openai-responses"> => m.api === "openai-responses")
		.map((m) => ({
			...m,
			provider: providerId,
			baseUrl: openaiBaseUrl,
		}));
}

function projectGeminiModels(providerId: string, openaiBaseUrl: string): Model<"openai-completions">[] {
	return getBuiltinModels("google")
		.filter((m) => m.id.startsWith("gemini-") && !m.id.includes("robotics"))
		.map((m): Model<"openai-completions"> => ({
			id: m.id,
			name: m.name,
			api: "openai-completions",
			provider: providerId,
			baseUrl: openaiBaseUrl,
			reasoning: m.reasoning,
			...(m.thinkingLevelMap ? { thinkingLevelMap: m.thinkingLevelMap } : {}),
			input: [...m.input],
			...(m.inputLimits ? { inputLimits: m.inputLimits } : {}),
			cost: { ...m.cost },
			contextWindow: m.contextWindow,
			maxTokens: m.maxTokens,
			compat: {
				supportsStore: false,
				supportsDeveloperRole: false,
				supportsReasoningEffort: m.reasoning,
				supportsUsageInStreaming: true,
				supportsFinishReason: true,
				maxTokensField: "max_tokens",
			},
			type: "chat",
		}));
}

export function buildRelayModels(spec: RelayProviderSpec): Model<Api>[] {
	const openaiBaseUrl = resolveBaseUrl(spec.openaiBaseUrlEnvVar, spec.openaiBaseUrl);
	const anthropicBaseUrl = resolveBaseUrl(spec.anthropicBaseUrlEnvVar, spec.anthropicBaseUrl);
	return [
		...projectClaudeModels(spec.id, anthropicBaseUrl),
		...projectOpenAIModels(spec.id, openaiBaseUrl),
		...projectGeminiModels(spec.id, openaiBaseUrl),
	];
}

export function createRelayProvider(spec: RelayProviderSpec): Provider {
	return createProvider({
		id: spec.id,
		name: spec.name,
		auth: {
			apiKey: envApiKeyAuth(`${spec.name} API key`, [spec.envVar]),
		},
		models: buildRelayModels(spec),
		api: {
			"anthropic-messages": anthropicMessagesApi(),
			"openai-responses": openAIResponsesApi(),
			"openai-completions": openAICompletionsApi(),
		},
	});
}

export function createRelayProviders(): Provider[] {
	return RELAY_PROVIDER_SPECS.map(createRelayProvider);
}
