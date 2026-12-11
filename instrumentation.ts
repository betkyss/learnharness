/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		// Node's 250 ms per-address default abandons slow IPv4 connects on DNS64 networks with no IPv6 route.
		(await import("node:net")).setDefaultAutoSelectFamilyAttemptTimeout(2000);
		// Run the retirement only when starting the app, never during build.
		if (process.env.NEXT_PHASE !== "phase-production-build") {
			const { removeRetiredProviderKeys } = await import("./src/store/auth.ts");
			try { removeRetiredProviderKeys(); }
			catch { console.error("[migration] Could not remove retired provider keys."); }
			const { resetRetiredModelSelections } = await import("./src/store/retired-models.ts");
			const failures = resetRetiredModelSelections();
			if (failures) console.error(`[migration] Could not reset retired model selections in ${failures} record(s).`);
		}
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		// Warm the opted-in catalog without making HTTP startup depend on the CLI.
		const { refreshAntigravityConnection } = await import("./src/server/antigravity-connection.ts");
		void refreshAntigravityConnection().catch(() => console.error("[antigravity] Could not initialize the connection."));
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
		if (process.env.NEXT_PHASE !== "phase-production-build") {
			// The teacher can outlive every window. Restore interrupted turns
			// at server startup; don't hold server readiness on a model call.
			const { startTeacherRecovery } = await import("./src/server/teacher-recovery-boot.ts");
			void startTeacherRecovery().catch(() => console.error("[teacher-recovery] Could not scan interrupted turns."));
		}
	}
}
