import { lessonText, type LessonRow } from "./lesson-find-text";

self.onmessage = ({ data }: MessageEvent<LessonRow[]>) => {
	const index = new Map<string, string[]>();
	for (const row of data) {
		const runs = lessonText(row.parts);
		if (!runs) { self.postMessage(null); return; }
		index.set(row.id, runs);
	}
	self.postMessage(index);
};
