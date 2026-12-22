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

import { assistantOwnerIndex } from "../src/core/plugin-problems.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

test("practice lookup uses first matching assistant and never reuses a stale mutable index", () => {
	const input = [{ id: "same", role: "user" }, { id: "same", role: "assistant" }, { id: "same", role: "assistant" }] as LhMessage[];
	const stable = copyImmutableData(input);
	assert.equal(assistantOwnerIndex(stable, "same"), 1);
	assert.equal(assistantOwnerIndex(stable, "__proto__"), -1);
	assert.equal(assistantOwnerIndex(input, "same"), 1);
	input.shift();
	assert.equal(assistantOwnerIndex(input, "same"), 0);
	assert.equal(assistantOwnerIndex(stable, "same"), 1);
	assert.equal(assistantOwnerIndex(copyImmutableData(input), "same"), 0);
});
