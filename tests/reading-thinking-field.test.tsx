import React from "react";
(globalThis as Record<string, unknown>).React = React;
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ReadingThinkingField } from "../components/reading-thinking.tsx";

describe("the reading-thinking field (owner round, 2026-10-07)", () => {
	it("carries vertical padding — the 1px-scrollbar absorption", () => {
		const html = renderToStaticMarkup(
			<ReadingThinkingField value="" revision={0} onChange={() => {}} claim={false} />,
		);
		const field = html.match(/<div[^>]*data-file-path-input[^>]*>/)?.[0];
		assert.ok(field?.includes("py-2.5"), "the editable area has vertical padding");
		assert.ok(field?.includes("max-h-32"), "long drafts can scroll inside the field");
	});
});
