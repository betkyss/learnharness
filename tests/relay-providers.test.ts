import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
	ALL_PROVIDER_KEYS,
	AUTH_PROVIDER_KEYS,
	RELAY_PROVIDER_KEYS,
	isRelayProviderEnvVar,
} from "../src/core/auth-keys.ts";
import { piEngineForSpec } from "../src/agent/models.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-relay-providers-"));
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const {
	deleteKey,
	isWritableAuthKey,
	keyStatuses,
	providerKeyList,
	providerKeyPresent,
	saveKey,
} = await import("../src/server/keys.ts");
const {
	catalogProviders,
	modelCatalog,
	validateModelsSettings,
} = await import("../src/server/model-catalog.ts");
const { formatProviderName } = await import("../components/model-catalog.ts");

after(() => {
	delete process.env.TOKENDOS_API_KEY;
	delete process.env.CODEKEY_API_KEY;
	delete process.env.TOKENDOS_OPENAI_BASE_URL;
	delete process.env.TOKENDOS_ANTHROPIC_BASE_URL;
	delete process.env.CODEKEY_OPENAI_BASE_URL;
	delete process.env.CODEKEY_ANTHROPIC_BASE_URL;
	fs.rmSync(scratch, { recursive: true, force: true });
});

describe("TokenDos & CodeKey relay providers", () => {
	it("RELAY_PROVIDER_KEYS are listed in ALL_PROVIDER_KEYS and distinct from AUTH_PROVIDER_KEYS", () => {
		assert.equal(RELAY_PROVIDER_KEYS.length, 2);
		const ids = RELAY_PROVIDER_KEYS.map((p) => p.id).sort();
		assert.deepEqual(ids, ["codekey", "tokendos"]);

		for (const relay of RELAY_PROVIDER_KEYS) {
			assert.ok(!AUTH_PROVIDER_KEYS.some((p) => p.id === relay.id), `${relay.id} must not be in AUTH_PROVIDER_KEYS`);
			assert.ok(ALL_PROVIDER_KEYS.some((p) => p.id === relay.id), `${relay.id} must be in ALL_PROVIDER_KEYS`);
			assert.ok(isRelayProviderEnvVar(relay.envVar), `${relay.envVar} must be recognized as a relay env var`);
			assert.ok(isWritableAuthKey(relay.envVar), `${relay.envVar} must be writable`);
		}
	});

	it("providerKeyList includes TokenDos and CodeKey with proper names", () => {
		const list = providerKeyList();
		const tokendos = list.find((p) => p.id === "tokendos");
		const codekey = list.find((p) => p.id === "codekey");

		assert.ok(tokendos);
		assert.equal(tokendos.label, "TokenDos");
		assert.equal(tokendos.envVar, "TOKENDOS_API_KEY");

		assert.ok(codekey);
		assert.equal(codekey.label, "CodeKey");
		assert.equal(codekey.envVar, "CODEKEY_API_KEY");

		assert.equal(formatProviderName("tokendos"), "TokenDos");
		assert.equal(formatProviderName("codekey"), "CodeKey");
	});

	it("catalogProviders reports keyPresent: false before key is added", () => {
		const providers = catalogProviders();
		const tokendos = providers.find((p) => p.id === "tokendos");
		const codekey = providers.find((p) => p.id === "codekey");

		assert.ok(tokendos);
		assert.equal(tokendos.keyPresent, false);
		assert.ok(codekey);
		assert.equal(codekey.keyPresent, false);
	});

	it("saving TOKENDOS_API_KEY validates shape and federates TokenDos into catalog", () => {
		const badSave = saveKey("TOKENDOS_API_KEY", "short");
		assert.equal(badSave.ok, false);

		const goodSave = saveKey("TOKENDOS_API_KEY", "lc_sk_test_key_tokendos_12345");
		assert.equal(goodSave.ok, true);
		assert.equal(providerKeyPresent("tokendos"), true);

		const statuses = keyStatuses();
		const row = statuses.find((s) => s.id === "TOKENDOS_API_KEY");
		assert.ok(row);
		assert.equal(row.present, true);
		assert.equal(row.source, "file");

		const providers = catalogProviders();
		const tokendos = providers.find((p) => p.id === "tokendos");
		assert.ok(tokendos);
		assert.equal(tokendos.keyPresent, true);

		const cat = modelCatalog();
		const tokendosModels = cat.models.filter((m) => m.provider === "tokendos");
		assert.ok(tokendosModels.length > 50, `Expected many models, got ${tokendosModels.length}`);

		// Verifies GPT, Claude, and Gemini models exist
		assert.ok(tokendosModels.some((m) => m.id === "gpt-6.2-sol"));
		assert.ok(tokendosModels.some((m) => m.id === "claude-opus-5-5"));
		assert.ok(tokendosModels.some((m) => m.id === "gemini-4-argon"));
	});

	it("saving CODEKEY_API_KEY federates CodeKey into catalog with GPT, Claude, Gemini", () => {
		const goodSave = saveKey("CODEKEY_API_KEY", "sk-codekey-test-credential-12345");
		assert.equal(goodSave.ok, true);
		assert.equal(providerKeyPresent("codekey"), true);

		const cat = modelCatalog();
		const codekeyModels = cat.models.filter((m) => m.provider === "codekey");
		assert.ok(codekeyModels.length > 50, `Expected many models, got ${codekeyModels.length}`);

		assert.ok(codekeyModels.some((m) => m.id === "gpt-6.2-astra"));
		assert.ok(codekeyModels.some((m) => m.id === "claude-sonnet-5-5"));
		assert.ok(codekeyModels.some((m) => m.id === "gemini-4-carbon"));
	});

	it("piEngineForSpec resolves valid PiEngine for TokenDos and CodeKey models across all protocols", () => {
		// Claude model on Anthropic Messages
		const engineClaude = piEngineForSpec({ provider: "tokendos", id: "claude-opus-5-5" });
		assert.equal(engineClaude.model.provider, "tokendos");
		assert.equal(engineClaude.model.api, "anthropic-messages");
		assert.equal(engineClaude.model.baseUrl, "https://api.tokendos.com");

		// OpenAI model on OpenAI Responses
		const engineOpenAI = piEngineForSpec({ provider: "tokendos", id: "gpt-6.2-sol" });
		assert.equal(engineOpenAI.model.provider, "tokendos");
		assert.equal(engineOpenAI.model.api, "openai-responses");
		assert.equal(engineOpenAI.model.baseUrl, "https://api.tokendos.com/v1");

		// Gemini model on OpenAI Completions
		const engineGemini = piEngineForSpec({ provider: "codekey", id: "gemini-4-argon" });
		assert.equal(engineGemini.model.provider, "codekey");
		assert.equal(engineGemini.model.api, "openai-completions");
		assert.equal(engineGemini.model.baseUrl, "https://api.codekey.ai/v1");
	});

	it("validateModelsSettings accepts slot selections for TokenDos and CodeKey", () => {
		const valid = validateModelsSettings({
			strong: { model: { provider: "tokendos", id: "claude-opus-5-5" }, thinkingLevel: "high" },
			cheap: { model: { provider: "codekey", id: "gemini-4-argon" } },
			vision: { model: { provider: "tokendos", id: "gpt-6.2-sol" } },
		});
		assert.equal(valid.ok, true);

		const invalid = validateModelsSettings({
			strong: { model: { provider: "tokendos", id: "nonexistent-model" } },
		});
		assert.equal(invalid.ok, false);
	});

	it("deleteKey clears TokenDos and CodeKey keys", () => {
		deleteKey("TOKENDOS_API_KEY");
		deleteKey("CODEKEY_API_KEY");

		assert.equal(providerKeyPresent("tokendos"), false);
		assert.equal(providerKeyPresent("codekey"), false);

		const providers = catalogProviders();
		assert.equal(providers.find((p) => p.id === "tokendos")?.keyPresent, false);
		assert.equal(providers.find((p) => p.id === "codekey")?.keyPresent, false);
	});
});
