import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSessionRecordJSON, copyImmutableData } from "../src/core/immutable-data.ts";

test("record ingress owns only the detached message tree, including literal special keys", () => {
	const record = parseSessionRecordJSON('{"messages":[{"content":[{"__proto__":{"text":"owned"}}]}],"extra":{}}') as {messages: {content: {__proto__: {text:string}}[]}[]; extra: object};
	assert.equal(copyImmutableData(record.messages), record.messages);
	assert.ok(Object.isFrozen(record.messages[0]!.content[0]!.__proto__));
	assert.ok(!Object.isFrozen(record.extra));
	assert.ok(!Object.isFrozen(record));
	assert.notEqual(copyImmutableData(record.extra), record.extra);
	assert.throws(() => parseSessionRecordJSON("{"), SyntaxError);
});
