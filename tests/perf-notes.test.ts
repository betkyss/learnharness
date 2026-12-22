import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { test } from "node:test";

const { allowsNotesRead } = createRequire(import.meta.url)("../scripts/lib/perf-notes.cjs");

test("the isolated Notes benchmark grants only its own synthetic read, never edits or other sessions", () => {
	const config = { isolated: true, url: "http://127.0.0.1:3210", groups: ["notes"] };
	const bytes = Buffer.from(JSON.stringify({ operation: "read-note", input: { sessionId: "chat_long" } }));
	const request = {
		method: "POST", resourceType: "xhr", initiatorOrigin: config.url,
		url: `${config.url}/api/plugins/session-notes/call`, uploadData: [{ bytes }],
	};
	assert.equal(allowsNotesRead(config, request), true);
	assert.equal(allowsNotesRead({ ...config, isolated: false }, request), false);
	assert.equal(allowsNotesRead({ ...config, groups: [] }, request), false);
	assert.equal(allowsNotesRead(config, { ...request, url: request.url + "?write=1" }), false);
	assert.equal(allowsNotesRead(config, { ...request, initiatorOrigin: "" }), false);
	for (const uploadData of [
		[{ bytes, file: "x" }], [{ bytes, blobUUID: "x" }], [{ bytes: bytes.subarray(1) }],
		[{ bytes }, { bytes }], [{ bytes: Buffer.from(bytes.toString().replace("chat_long", "chat_short")) }],
		[{ bytes: Buffer.from(bytes.toString().replace("read-note", "save-note")) }],
	]) assert.equal(allowsNotesRead(config, { ...request, uploadData }), false);
});
