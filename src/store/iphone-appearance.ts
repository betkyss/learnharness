import fs from "node:fs";
import path from "node:path";
import { IPHONE_APPEARANCE_FILE } from "../../config.ts";
import type { AppearanceSettings, Theme, ThemeStore, UserSettings } from "../core";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { themeStore } from "./themes.ts";

// The personal web installation and the desktop app share a data directory.
// Only the iPhone web client writes this overlay. A missing key inherits the Mac.
interface PhoneProfile {
	overrides?: AppearanceSettings;
	themes?: Theme[];
	hiddenThemes?: string[];
}

function readProfile(): PhoneProfile {
	try { return JSON.parse(fs.readFileSync(IPHONE_APPEARANCE_FILE, "utf8")) as PhoneProfile; }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw error;
	}
}

function writeProfile(profile: PhoneProfile) {
	fs.mkdirSync(path.dirname(IPHONE_APPEARANCE_FILE), { recursive: true });
	writeFileAtomicSync(IPHONE_APPEARANCE_FILE, JSON.stringify(profile, null, "\t"));
}

export function isIPhoneAppearance(headers?: Pick<Headers, "get">) {
	return /\biPhone\b/i.test(headers?.get("user-agent") ?? "");
}

export function phoneAppearance(base?: AppearanceSettings): AppearanceSettings {
	const overrides = readProfile().overrides;
	return {
		...base, ...overrides,
		...(overrides?.colors && { colors: { ...base?.colors, ...overrides.colors } }),
		...(overrides?.mdRendering && { mdRendering: { ...base?.mdRendering, ...overrides.mdRendering } }),
		...(overrides?.expandByDefault && { expandByDefault: { ...base?.expandByDefault, ...overrides.expandByDefault } }),
	};
}

export function appearanceRecord(record: UserSettings | null, phone: boolean): UserSettings | null {
	return phone ? { version: 1, ...record, appearance: phoneAppearance(record?.appearance) } : record;
}

function changedOverrides(existing: object, before: object, next: object) {
	const out: Record<string, unknown> = { ...existing };
	for (const field of new Set([...Object.keys(before), ...Object.keys(next)])) {
		const previous = Object.hasOwn(before, field) ? Reflect.get(before, field) : undefined;
		const value = Object.hasOwn(next, field) ? Reflect.get(next, field) : undefined;
		if (field === "colors" || field === "mdRendering" || field === "expandByDefault") {
			const current = out[field];
			const group = changedOverrides(current && typeof current === "object" ? current : {}, previous ?? {}, value ?? {});
			if (Object.keys(group).length) out[field] = group;
			else delete out[field];
		} else if (previous !== value) {
			if (value === undefined) delete out[field];
			else out[field] = value;
		}
	}
	return out;
}

export function savePhoneAppearance(before: AppearanceSettings, next: AppearanceSettings) {
	const profile = readProfile();
	profile.overrides = changedOverrides(profile.overrides ?? {}, before, next);
	writeProfile(profile);
}

// Imported themes and removals on the phone affect only its catalog.
// A desktop import remains available on the phone unless explicitly hidden there.
export const phoneThemeStore: ThemeStore = {
	listThemes() {
		const profile = readProfile();
		const local = profile.themes ?? [];
		const localIds = new Set(local.map(t => t.id));
		const inherited = themeStore.listThemes().filter(t => !localIds.has(t.id) && !profile.hiddenThemes?.includes(t.id));
		return [...inherited, ...local].sort((a, b) => a.id.localeCompare(b.id));
	},
	readTheme(id) {
		const profile = readProfile();
		return profile.themes?.find(t => t.id === id) ?? (profile.hiddenThemes?.includes(id) ? null : themeStore.readTheme(id));
	},
	writeTheme(id, theme) {
		const profile = readProfile();
		profile.themes = [...(profile.themes ?? []).filter(t => t.id !== id), { ...theme, id, builtin: false }];
		writeProfile(profile);
	},
	deleteTheme(id) {
		const profile = readProfile();
		profile.themes = profile.themes?.filter(t => t.id !== id);
		if (themeStore.readTheme(id)) profile.hiddenThemes = [...new Set([...(profile.hiddenThemes ?? []), id])];
		writeProfile(profile);
	},
};
