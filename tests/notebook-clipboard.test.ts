import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_IMPORT_BODY_BYTES } from "../lib/notes-import-limits.ts";
import { SessionModel } from "../components/session-core.ts";
import { claimClipboardImages, ClipboardImageDraft } from "../components/clipboard-images.ts";

function clipboard(files: File[], items: File[]) {
	const event = {
		defaultPrevented: false,
		clipboardData: { files, items: items.map(file => ({ kind: "file", type: file.type, getAsFile: () => file })) },
		preventDefault() { event.defaultPrevented = true; },
	};
	return event as unknown as ClipboardEvent;
}

test("takes a nameless screenshot from clipboard items and claims paste before the text editor", () => {
	const screenshot = new File(["image"], "", { type: "image/png" });
	const event = clipboard([], [screenshot]);
	assert.equal(claimClipboardImages(event, files => assert.deepEqual(files, [screenshot])), true);
	assert.equal(event.defaultPrevented, true);
});

test("preserves genuine repeats without duplicating the files and items views of a paste", () => {
	const a = new File(["image"], "", { type: "image/png" });
	const b = new File(["image"], "", { type: "image/png" });
	const event = clipboard([a], [b, b]);
	assert.equal(claimClipboardImages(event, files => assert.deepEqual(files, [a, b])), true);
});

test("leaves text and clipboard events claimed by a different editor alone", () => {
	const text = new File(["working"], "notes.txt", { type: "text/plain" });
	const event = clipboard([text], [text]);
	assert.equal(claimClipboardImages(event, () => assert.fail("text is not an image")), false);
	assert.equal(event.defaultPrevented, false);
	const claimed = clipboard([], [new File(["image"], "", { type: "image/png" })]);
	claimed.preventDefault();
	assert.equal(claimClipboardImages(claimed, () => assert.fail("paste already claimed")), false);
});

test("capture(refresh) refreshes after acknowledging only the captured ids", () => {
	const draft = new ClipboardImageDraft();
	const png = (name: string) => new File(["image"], name, { type: "image/png" });
	draft.add([png("reading.png")], "readingThinking");
	draft.add([png("answer.png")]);
	const seen: string[][] = [];
	const snapshot = draft.capture(() => seen.push(draft.images.map(image => image.name)));
	draft.add([png("newer.png")], "readingThinking");
	assert.deepEqual(seen, [], "capture does not mutate or refresh the draft");
	snapshot.accepted();
	assert.deepEqual(seen, [["newer.png"]]);
});

test("concurrent picker batches reserve from the same queue as paste and keep phone photo conversion", async () => {
	const draft = new ClipboardImageDraft();
	const gif = (name: string) => new File([Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64")], name, { type: "image/gif" });
	const signal = new AbortController().signal;
	const jpg = "/9j/";
	let conversions = 0, closed = 0;
	const canvas = { width: 0, height: 0, getContext: () => ({ drawImage() {} }), toDataURL: () => `data:image/jpeg;base64,${jpg}` };
	const globals = {
		document: { createElement: (tag: string) => { assert.equal(tag, "canvas"); return canvas; } },
		createImageBitmap: async () => { conversions++; return { width: 4032, height: 3024, close: () => { closed++; } }; },
	};
	const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	try {
		Object.assign(globalThis, globals);
		const p1 = draft.addPicked([new File(["heic fixture"], "phone.heic", { type: "image/heic" }), gif("one.gif")]);
		draft.add([gif("two.gif")]);
		const p2 = draft.addPicked([gif("three.gif"), gif("not-picked.gif")]);
		draft.add([gif("not-pasted.gif")]);
		assert.deepEqual(draft.images.map(img => img.name), ["phone.heic", "one.gif", "two.gif", "three.gif"]);
		assert.match(draft.notice, /Up to 4 images/);
		await assert.rejects(draft.capture().encode(signal), /still being prepared/);
		await Promise.all([p1, p2]);
		assert.equal(conversions, 1);
		assert.equal(closed, 1);
		assert.deepEqual([canvas.width, canvas.height], [2048, 1536]);
		assert.deepEqual(draft.images[0]?.prepared, { type: "image", mimeType: "image/jpeg", data: jpg });
	} finally {
		for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

for (const steer of [false, true]) test(`final UTF-8 JSON byte cap prevents an oversized ${steer ? "steer" : "chat"} POST and does not acknowledge the draft`, async () => {
	const postBodies: string[] = [];
	const model = new SessionModel({ chatId: "fixture", initialMessages: [], fetch: async (url, init) => {
		if (init?.method === "POST") {
			postBodies.push(String(init.body));
			return Response.json({ ok: true });
		}
		if (String(url).endsWith("/stream")) return new Response("data: [DONE]\n\n");
		return Response.json({ messages: [], turnInFlight: false });
	} });
	const images = Array.from({ length: 4 }, () => ({ type: "image" as const, mimeType: "image/gif", data: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" }));
	const draft = new ClipboardImageDraft();
	draft.restoreOpening(images);
	const signal = new AbortController().signal;
	const capture = draft.capture();
	const send = async (text: string) => steer
		? model.steer(text, await capture.encode(signal), capture.accepted)
		: model.send({ type: "text", text, images: await capture.encode(signal) }, capture.accepted);
	// Fits by JS string length, but not by wire size once the images and
	// JSON envelope are included. The body (not the input alone) is bounded.
	const text = "💡".repeat(MAX_IMPORT_BODY_BYTES / 4);
	assert.ok(text.length < MAX_IMPORT_BODY_BYTES);
	assert.equal(await send(text), false);
	assert.match(model.getState().error?.message ?? "", /submission is too large/);
	assert.equal(postBodies.length, 0);
	assert.equal(draft.images.length, 4);
	assert.equal(await send("updated text"), true);
	assert.equal(postBodies.length, 1);
	assert.deepEqual(JSON.parse(postBodies[0]!).input.images, images);
	assert.equal(draft.images.length, 0);
});
