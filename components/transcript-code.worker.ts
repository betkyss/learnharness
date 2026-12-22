import { code, type HighlightOptions, type HighlightResult } from "@streamdown/code";

// A cold TextMate grammar can monopolize the renderer for several frames.
// Keep the same native plugin, languages and palettes off the UI thread.
self.onmessage = ({ data }: MessageEvent<{ id: number; options: HighlightOptions }>) => {
	const reply = (result: HighlightResult) => self.postMessage({ id: data.id, result });
	const cached = code.highlight(data.options, reply);
	if (cached) reply(cached);
};
