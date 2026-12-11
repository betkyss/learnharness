import fs from "node:fs";
import path from "node:path";
import { PATHS, SETTINGS_FILE } from "../../config.ts";
import { CURRENT_CHAT_VERSION } from "../core/contracts/chat.ts";
import { BACKGROUND_MODEL_ROLES, CURRENT_SETTINGS_VERSION, MODEL_SLOTS } from "../core/settings.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

function object(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Model, reasoning, speed, and cache are independent settings. Drop only
 * the unavailable model pin; the ordinary fallback chain handles the rest. */
function clearPin(value: unknown): boolean {
	const binding = object(value);
	const provider = object(binding?.model)?.provider;
	if (!binding || (provider !== "codekey" && provider !== "tokendos")) return false;
	delete binding.model;
	return true;
}

function clearSettingsPins(record: Record<string, unknown>): boolean {
	const slots = object(record.models);
	const roles = object(object(record.agent)?.models);
	let changed = false;
	for (const slot of MODEL_SLOTS) if (clearPin(slots?.[slot])) changed = true;
	for (const role of BACKGROUND_MODEL_ROLES) if (clearPin(roles?.[role])) changed = true;
	return changed;
}

function migrateFile(file: string, version: number, patch: (record: Record<string, unknown>) => boolean): void {
	const stat = fs.lstatSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false });
	if (!stat?.isFile()) return;
	const record = object(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")));
	if (!record || (typeof record.version === "number" && record.version > version)) return;
	if (patch(record)) writeFileAtomicSync(file, JSON.stringify(record, null, "\t"), { mode: stat.mode & 0o777 });
}

/** Run before serving settings or chats. No marker is needed: unchanged
 * records are not rewritten, and a failed write is retried on next boot. */
export function resetRetiredModelSelections(): number {
	let failures = 0;
	try { migrateFile(SETTINGS_FILE, CURRENT_SETTINGS_VERSION, clearSettingsPins); }
	catch { failures++; }
	try {
		for (const entry of fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats, { withFileTypes: true })) {
			if (!entry.isFile() || !/^[A-Za-z0-9_-]+\.json$/.test(entry.name)) continue;
			try {
				migrateFile(path.join(/* turbopackIgnore: true */ PATHS.chats, entry.name), CURRENT_CHAT_VERSION,
					chat => clearPin(chat.settings));
			} catch { failures++; }
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") failures++;
	}
	return failures;
}
