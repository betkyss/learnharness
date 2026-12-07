import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BrailleSpinner, LOADING_SIZE_CLASSES, LoadingIndicator, type LoadingSize } from "../components/braille-spinner.tsx";

describe("LoadingIndicator — unified icon-only loading animation", () => {
	it("renders centered icon-only BrailleSpinner with sr-only label and responsive mobile/desktop sizing", () => {
		for (const size of ["inline", "compact", "section", "page"] as LoadingSize[]) {
			const html = renderToStaticMarkup(<LoadingIndicator size={size} label="Loading test…" />);
			assert.match(html, /role="status"/, `${size} must expose role="status"`);
			assert.match(html, /data-testid="braille-spinner"/, `${size} must render BrailleSpinner`);
			assert.match(html, /aria-hidden="true"/, `${size} decorative SVG must not duplicate status role`);
			assert.match(html, /<span class="sr-only">Loading test…<\/span>/, `${size} must keep text visually hidden in sr-only`);
			assert.match(html, /items-center justify-center/, `${size} must be centered cleanly`);
			if (size !== "inline") {
				assert.match(LOADING_SIZE_CLASSES[size].spinner, /md:h-/, `${size} must define responsive desktop sizing`);
			}
		}
	});

	it("standalone BrailleSpinner keeps role=status and aria-label for inline busy rows", () => {
		const html = renderToStaticMarkup(<BrailleSpinner label="Loading session" />);
		assert.match(html, /role="status"/);
		assert.match(html, /aria-label="Loading session"/);
		assert.doesNotMatch(html, /aria-hidden="true"/);
	});

	it("core loading surfaces use unified BrailleSpinner/LoadingIndicator without mismatched spinners or visible loading words", () => {
		const newLoadingSrc = readFileSync(new URL("../app/chat/new/loading.tsx", import.meta.url), "utf8");
		assert.ok(newLoadingSrc.includes("LoadingIndicator"), "/chat/new/loading.tsx must use LoadingIndicator");
		assert.ok(!newLoadingSrc.includes("animate-pulse"), "/chat/new/loading.tsx must not render mismatched pulse skeletons");

		const sessionHeaderSrc = readFileSync(new URL("../components/session-header.tsx", import.meta.url), "utf8");
		assert.ok(!sessionHeaderSrc.includes("bottom-0.5 right-1"), "session header spinner must not be stuck in a random corner");

		const graphSrc = readFileSync(new URL("../components/graph-view.tsx", import.meta.url), "utf8");
		assert.ok(!graphSrc.includes("Loader2Icon"), "graph-view must not mix Loader2Icon with BrailleSpinner");
		assert.ok(!graphSrc.includes("<span>Loading knowledge graph"), "graph-view loading state must be icon-only");

		const mdBlocksSrc = readFileSync(new URL("../components/md-blocks.tsx", import.meta.url), "utf8");
		assert.ok(!mdBlocksSrc.includes("animate-spin rounded-full"), "md-blocks must not use CSS border-ring spinner");

		const overlaySrc = readFileSync(new URL("../components/session-overlay.tsx", import.meta.url), "utf8");
		assert.ok(!overlaySrc.includes("animate-spin rounded-full"), "session-overlay must not use CSS border-ring spinner");
		assert.ok(!overlaySrc.includes("Rendering diagram…\n"), "session-overlay must not show visible loading words");

		const dictationSrc = readFileSync(new URL("../components/dictation.tsx", import.meta.url), "utf8");
		assert.ok(!dictationSrc.includes("Loader2Icon"), "dictation must use BrailleSpinner instead of Loader2Icon");
	});
});
