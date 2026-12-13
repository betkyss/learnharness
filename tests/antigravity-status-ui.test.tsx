import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AntigravitySetup, antigravityStatusLabel } from "../components/settings/antigravity-status.tsx";
import { ANTIGRAVITY_MINIMUM_VERSION } from "../src/core/contracts/antigravity.ts";

test("installation status does not claim model access merely from the minimum version", () => {
	assert.equal(antigravityStatusLabel({ state: "meets-minimum", version: "1.5.28", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION, catalogError: "Discovery failed" }), "Version 1.5.28 · meets minimum");
});

test("setup explains the CLI version requirement and native tool permissions", () => {
	const html = renderToStaticMarkup(<AntigravitySetup />);
	assert.ok(html.includes(ANTIGRAVITY_MINIMUM_VERSION));
	assert.match(html, /native tool permissions/);
});
