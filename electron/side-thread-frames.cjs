const fs = require("node:fs");
const path = require("node:path");

// Electron display bounds are in DIP: browser zoom and window resizing do
// not change the profile. Equal-sized displays intentionally share a frame.
function displaySizeProfile({ width, height }) {
	return `${width}x${height}`;
}

const validProfile = (value) => typeof value === "string" && /^[1-9]\d{0,4}x[1-9]\d{0,4}$/.test(value);
const cleanFrame = (value) => {
	if (!value || typeof value !== "object") return null;
	const { x, y, width, height } = value;
	return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0 ? { x, y, width, height } : null;
};

// This belongs to Electron's userData, not to the app bundle, the renderer
// origin (which can change ports), or the server shared with other devices.
function sideThreadFrameStore(directory, onError = () => {}) {
	const file = path.join(directory, "side-thread-frames.json");
	const frames = new Map();
	try {
		const saved = JSON.parse(fs.readFileSync(file, "utf8"));
		for (const [profile, value] of Object.entries(saved ?? {}).slice(-32)) {
			const frame = cleanFrame(value);
			if (validProfile(profile) && frame) frames.set(profile, frame);
		}
	} catch (error) {
		if (error.code !== "ENOENT") onError(error);
	}
	function save(profile, value) {
		const frame = cleanFrame(value);
		if (!validProfile(profile) || !frame) return;
		frames.delete(profile);
		frames.set(profile, frame);
		if (frames.size > 32) frames.delete(frames.keys().next().value);
		try {
			fs.writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(frames)), { mode: 0o600 });
			fs.renameSync(`${file}.tmp`, file);
		} catch (error) {
			onError(error);
		}
	}
	return {
		// The old single global frame can seed one desktop profile. New
		// profiles otherwise start from their usual anchored placement.
		read(profile, legacyFrame) {
			if (!frames.size && legacyFrame) save(profile, legacyFrame);
			return { profile, frame: frames.get(profile) ?? null };
		},
		save,
	};
}

module.exports = { displaySizeProfile, sideThreadFrameStore };
