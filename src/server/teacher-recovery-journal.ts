import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { PATHS } from "../../config.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "../store/atomic-write.ts";

export type TeacherCheckpoint = {
	chatId: string;
	token: string;
	base: string[];
	text: string;
	uncertain: boolean;
};

export type TeacherCheckpointWriter = {
	save(text: string, uncertain: boolean): void;
	clear(): void;
};

// Like the other fs stores, this journal assumes one server owner per data
// profile. Synchronous read/check/mutate sequences fence writers on that
// server, not concurrent processes sharing LH_DATA_DIR.
const JOURNAL_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "teacher-recovery");
const CHECKPOINT_NAME = /^[a-f0-9]{64}\.json$/;

function checkpointName(chatId: string): string {
	// Never interpolate the ID itself into a path. Hash the JSON string so
	// even lone UTF-16 surrogates don't collapse to the same UTF-8 bytes.
	return `${createHash("sha256").update(JSON.stringify(chatId)).digest("hex")}.json`;
}

function checkpointPath(name: string): string {
	return path.join(/* turbopackIgnore: true */ JOURNAL_DIR, name);
}

function hasPrivateDirectory(): boolean {
	// Trust the configured data root, but never follow a journal-directory
	// symlink or use an existing directory accessible to other users on POSIX.
	const stat = fs.lstatSync(/* turbopackIgnore: true */ JOURNAL_DIR, { throwIfNoEntry: false });
	return stat?.isDirectory() === true && (process.platform === "win32" || (stat.mode & 0o077) === 0);
}

function isCheckpoint(value: unknown): value is TeacherCheckpoint {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Partial<TeacherCheckpoint>;
	return typeof record.chatId === "string" && typeof record.token === "string" && record.token.length > 0
		&& Array.isArray(record.base) && record.base.every((id) => typeof id === "string")
		&& typeof record.text === "string" && typeof record.uncertain === "boolean";
}

function readFile(name: string): TeacherCheckpoint | undefined {
	const file = checkpointPath(name);
	try {
		const stat = fs.lstatSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false });
		if (!stat?.isFile() || stat.nlink !== 1) return undefined;
		const record: unknown = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8"));
		if (isCheckpoint(record) && checkpointName(record.chatId) === name) return record;
	} catch {
		// An unreadable or damaged record must not stop recovery of other chats.
	}
	return undefined;
}

/** Claim the chat immediately, replacing any previous turn's checkpoint. */
export function startTeacherCheckpoint(chatId: string, base: string[]): TeacherCheckpointWriter {
	fs.mkdirSync(/* turbopackIgnore: true */ JOURNAL_DIR, { recursive: true, mode: 0o700 });
	if (!hasPrivateDirectory()) throw new Error("Teacher recovery journal is not a private directory");
	const initial: TeacherCheckpoint = { chatId, token: randomUUID(), base: [...base], text: "", uncertain: false };
	const file = checkpointPath(checkpointName(chatId));
	writeCheckpoint(file, initial);
	return {
		save(text, uncertain) {
			// The on-disk token is authoritative even for an older module instance.
			if (readTeacherCheckpoint(chatId)?.token !== initial.token) return;
			writeCheckpoint(file, { ...initial, text, uncertain });
		},
		clear() {
			clearTeacherCheckpoint(chatId, initial.token);
		},
	};
}

function writeCheckpoint(file: string, record: TeacherCheckpoint): void {
	// Same-directory fsynced temp + rename; never fall back to in-place writes.
	writeFileAtomicSync(file, JSON.stringify(record), { mode: 0o600 });
}

export function readTeacherCheckpoint(chatId: string): TeacherCheckpoint | undefined {
	try {
		if (!hasPrivateDirectory()) return undefined;
	} catch {
		return undefined;
	}
	const record = readFile(checkpointName(chatId));
	return record?.chatId === chatId ? record : undefined;
}

export function listTeacherCheckpoints(): TeacherCheckpoint[] {
	let names: string[];
	try {
		if (!hasPrivateDirectory()) return [];
		names = fs.readdirSync(/* turbopackIgnore: true */ JOURNAL_DIR);
	} catch {
		return [];
	}
	const records: TeacherCheckpoint[] = [];
	for (const name of names) {
		if (!CHECKPOINT_NAME.test(name)) continue; // includes abandoned atomic-write temps
		const record = readFile(name);
		if (record) records.push(record);
	}
	return records;
}

export function clearTeacherCheckpoint(chatId: string, token: string): void {
	const current = readTeacherCheckpoint(chatId);
	if (!current || current.token !== token) return;
	const file = checkpointPath(checkpointName(chatId));
	fs.unlinkSync(/* turbopackIgnore: true */ file);
	removeLeftoverTemps(file);
}
