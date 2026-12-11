import { listTeacherCheckpoints, type TeacherCheckpoint } from "./teacher-recovery-journal.ts";

// Snapshot once per server process, not per route/module instance, window or
// reconnect. In particular a dev reload mustn't recover this process's work.
interface RecoveryBootState { started?: Promise<void> }
const host = globalThis as typeof globalThis & { __lhTeacherRecoveryBoot?: RecoveryBootState };

export function startTeacherRecovery(
	state: RecoveryBootState = (host.__lhTeacherRecoveryBoot ??= {}),
	list: () => TeacherCheckpoint[] = listTeacherCheckpoints,
	resume: (checkpoint: TeacherCheckpoint) => Promise<void> = async checkpoint => {
		const { resumeInterruptedTeacher } = await import("./chat-handler.ts");
		await resumeInterruptedTeacher(checkpoint);
	},
): Promise<void> {
	return state.started ??= Promise.resolve().then(async () => {
		// No chat-history scan. Only durable, explicitly armed turns are eligible.
		const pending = list();
		await Promise.all(pending.map(async checkpoint => {
			try { await resume(checkpoint); }
			catch { console.error("[teacher-recovery] Could not resume an interrupted turn."); }
		}));
	});
}
