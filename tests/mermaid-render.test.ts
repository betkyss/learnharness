import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderMermaid } from "../components/mermaid-render.ts";

const RUSSIAN_CALL_EDGE_FIXTURE = `graph LR
  model["Модель запрашивает lab_jev_check"] --> pi["Pi находит зарегистрированный инструмент"]
  pi --> call["Pi вызывает его функцию execute"]
  call --> result["Pi получает результат и передаёт content модели"]`;

describe("shared Pele diagram renderer", () => {
	it("renders valid flowcharts synchronously into Pele SVG without mutating quoted labels", () => {
		const source = 'graph TD\nA["call --> label"] --> B[Done]';
		const result = renderMermaid(source, undefined, "valid");
		assert.equal(result.error, null);
		assert.ok(result.svg?.includes("pele-flowchart"));
		assert.ok(result.svg?.includes("call --&gt; label") || result.svg?.includes("call --> label"));
		assert.ok(result.svg?.includes("Done"));
	});

	it("renders the Russian call --> result flowchart fixture via conservative call-edge fallback", () => {
		const result = renderMermaid(RUSSIAN_CALL_EDGE_FIXTURE, undefined, "ru-call");
		assert.equal(result.error, null, `expected clean Pele render, got: ${result.error}`);
		assert.ok(result.svg?.includes("pele-flowchart"));
		for (const id of ["model", "pi", "call", "result"]) {
			assert.ok(result.svg?.includes(`data-id="${id}"`), `missing node ${id}`);
		}
		assert.ok(result.svg?.includes("L_call_result_0"), "expected call -> result edge");
		assert.ok(result.svg?.includes("lab_jev_check"));
		assert.ok(result.svg?.includes("execute"));
		assert.ok(result.svg?.includes("content"));
	});

	it("returns an honest error without retrying unrelated invalid syntax", () => {
		const result = renderMermaid("invalid <diagram>");
		assert.equal(result.svg, null);
		assert.ok(result.error && result.error.length > 0);
	});

	it("re-renders the same unchanged call-edge source cleanly with distinct id prefixes", () => {
		const source = "flowchart TD\ncall --> result";
		const first = renderMermaid(source, undefined, "md-1");
		const second = renderMermaid(source, undefined, "ov-1");
		assert.equal(first.error, null);
		assert.equal(second.error, null);
		assert.ok(first.svg?.includes('data-id="call"'));
		assert.ok(second.svg?.includes('data-id="call"'));
		assert.equal(source, "flowchart TD\ncall --> result");
	});
});
