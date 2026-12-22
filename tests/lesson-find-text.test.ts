import assert from "node:assert/strict";
import { test } from "node:test";
import { lessonText } from "../components/lesson-find-text.ts";

const md = (text: string) => lessonText([{ text, markdown: true }]);

test("offscreen search reads prose and cells, not Markdown links or alignment", () => {
	assert.deepEqual(md("### Шаг **первый**\n\n[Пример](https://example.org) &amp; `тест`\n\n|Роль|Ответ|\n|---|---|\n|A|Задача|"),
		["Шаг первый", "Пример & тест", "Роль", "Ответ", "A", "Задача"]);
});

test("offscreen search keeps code and learner whitespace literal", () => {
	assert.deepEqual(lessonText([{ text: "```ts\n  a < b && b > c\n```", markdown: true }, { text: "**not bold**  42", markdown: false }]),
		["  a < b && b > c", "**not bold**  42"]);
});

test("offscreen search sends rendered-only math and diagrams to the live fallback", () => {
	for (const text of ["$x+y$", "```mermaid\ngraph LR\n```", "![alt](img.png)"]) assert.equal(md(text), null);
});
