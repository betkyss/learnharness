// A second OS process, synthetic registration and fake upstream only. No real
// account store, browser, or network. Replies expose only safe test results.
const { createChatGPT, fileStore } = require("../../electron/chatgpt.cjs");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
let rotations = 0;
const store = fileStore(process.argv[2]);
const connection = createChatGPT({ store, openExternal: () => assert.fail("unexpected sign-in"),
	onChange: packet => { if (packet.invalidate !== "none") process.send({ invalidate: packet.invalidate }); },
	fetch: async (target, options) => {
		if (target.endsWith("/oauth/token")) {
			assert.equal(options.body.get("refresh_token"), "fixture-before");
			rotations++;
			await delay(100);
			return Response.json({ access_token: "fixture-access-after", refresh_token: "fixture-after", token_type: "Bearer", expires_in: 3600 });
		}
		if (target.endsWith("/models")) {
			assert.equal(options.headers.Authorization, "Bearer fixture-access-after");
			return Response.json({ models: [{ slug: "fixture-model", display_name: "Fixture", visibility: "list" }] });
		}
		if (target.endsWith("/openid-configuration")) return Response.json({ issuer: "https://auth.openai.com", revocation_endpoint: "https://auth.openai.com/revoke" });
		assert.ok(target.endsWith("/revoke"));
		assert.equal(options.body.get("token"), "fixture-after");
		return new Response(null, { status: 200 });
	},
});
process.on("message", async ({ id, op, value }) => {
	try {
		let result;
		switch (op) {
			case "status": result = await connection.status(); break;
			case "models": result = { models: (await connection.models()).models, rotations }; break;
			case "select": result = await connection.select(value); break;
			case "consent": result = await connection.consent(value); break;
			case "logout": result = await connection.logout(value); break;
			case "hold": await store.exclusive(() => { process.send({ id, result: "held" }); return new Promise(() => {}); }); break;
			default: throw Error("unknown test operation");
		}
		process.send({ id, result });
	} catch (error) { process.send({ id, error: error.message }); }
});
