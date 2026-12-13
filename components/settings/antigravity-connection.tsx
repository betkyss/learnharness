"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ANTIGRAVITY_MINIMUM_VERSION, parseAntigravityVersion, type AntigravityCommand, type AntigravityStatus, type UserSettings } from "@/src/core";
import { useNotifyHub } from "@/components/server-events";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { Button } from "@/components/ui/button";
import { AntigravitySetup, antigravityStatusLabel } from "./antigravity-status";
import { ExternalCliRow } from "./external-cli-row";

const headers = { "x-learnharness-antigravity": "1" };
async function checkStatus(signal: AbortSignal, force: boolean): Promise<AntigravityStatus> {
	const response = await fetch(force ? "/api/antigravity" : "/api/antigravity?refresh=cached", { cache: "no-store", headers, signal });
	if (!response.ok) throw new Error("Antigravity status unavailable");
	const value = await response.json() as AntigravityStatus;
	if (!["not-found", "meets-minimum", "update-required", "version-unchecked"].includes(value.state)
		|| value.minimumVersion !== ANTIGRAVITY_MINIMUM_VERSION
		|| (value.version !== null && !parseAntigravityVersion(value.version))
		|| (value.modelCount !== undefined && (!Number.isSafeInteger(value.modelCount) || value.modelCount <= 0))
		|| (value.catalogError !== undefined && typeof value.catalogError !== "string")
		|| (value.login !== undefined && value.login !== "signing_in" && value.login !== "failed")) throw new Error("Invalid Antigravity status");
	return value;
}

export function AntigravityConnection() {
	const hub = useNotifyHub();
	const [enabled, setEnabled] = useState<boolean>();
	const [status, setStatus] = useState<AntigravityStatus | null>(null);
	const [saving, setSaving] = useState(false);
	const [checking, setChecking] = useState(false);
	const [error, setError] = useState<string>();
	const reader = useRef<AbortController>(undefined);
	const writer = useRef<AbortController>(undefined);
	const previous = useRef<AntigravityStatus | null>(null);

	const read = useCallback(async (mode: "settings" | "refresh" | "poll" = "settings") => {
		if (writer.current || (mode === "poll" && reader.current)) return;
		reader.current?.abort();
		const controller = new AbortController();
		const { signal } = controller;
		reader.current = controller;
		setChecking(mode !== "poll");
		try {
			if (mode !== "refresh") {
				const response = await fetch("/api/settings", { cache: "no-store", signal });
				if (!response.ok) throw new Error("Settings unavailable");
				const body = await response.json() as { settings: UserSettings | null };
				if (signal.aborted) return;
				const on = body.settings?.antigravity?.enabled === true;
				setEnabled(on);
				setError(undefined);
				if (!on) {
					setStatus(null);
					if (previous.current) notifySettingsSaved("keys");
					previous.current = null;
					return;
				}
			}
			const next = await checkStatus(signal, mode === "refresh");
			if (signal.aborted) return;
			const last = previous.current;
			previous.current = next;
			setStatus(next);
			setError(undefined);
			if (mode === "refresh" || last?.modelCount !== next.modelCount || last?.login !== next.login) notifySettingsSaved("keys");
		} catch {
			if (signal.aborted) return;
			// A transient poll failure must not hide Cancel while OAuth is running.
			if (previous.current?.login !== "signing_in") setStatus(null);
			setError("Could not load the Antigravity connection.");
		} finally {
			if (reader.current === controller) {
				reader.current = undefined;
				setChecking(false);
			}
		}
	}, []);
	const reload = useCallback(() => void read(), [read]);
	useSettingsSaved(section => { if (section === "antigravity") reload(); });
	useEffect(() => {
		reload();
		const off = hub?.subscribe("subscriptions-changed", reload);
		const offResync = hub?.onResync(context => { if (context.full) reload(); });
		return () => { reader.current?.abort(); writer.current?.abort(); off?.(); offResync?.(); };
	}, [hub, reload]);
	const signingIn = status?.login === "signing_in";
	useEffect(() => {
		if (!signingIn) return;
		const timer = setInterval(() => void read("poll"), 2000);
		return () => clearInterval(timer);
	}, [signingIn, read]);

	async function save(change: { enabled: boolean } | AntigravityCommand) {
		if (writer.current) return;
		reader.current?.abort();
		reader.current = undefined;
		setChecking(false);
		const controller = new AbortController();
		writer.current = controller;
		setError(undefined);
		setSaving(true);
		const toggle = "enabled" in change;
		try {
			const response = await fetch(toggle ? "/api/settings/antigravity" : "/api/antigravity", {
				method: toggle ? "PUT" : "POST", cache: "no-store", signal: controller.signal,
				headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(change),
			});
			if (!response.ok) throw new Error("Antigravity update failed");
			if (toggle) {
				const body = await response.json() as { settings: UserSettings };
				if (body.settings?.antigravity?.enabled !== change.enabled) throw new Error("Invalid settings response");
				if (controller.signal.aborted) return;
				setEnabled(change.enabled);
				setStatus(null);
				notifySettingsSaved("antigravity");
			}
		} catch {
			if (!controller.signal.aborted) setError(toggle ? "Could not save Antigravity settings." : "Could not update Antigravity sign-in. Try again.");
			return;
		} finally {
			if (writer.current === controller) writer.current = undefined;
			if (!controller.signal.aborted) setSaving(false);
		}
		// Another browser may have changed the connection while this reply was in flight.
		if (!controller.signal.aborted) reload();
	}

	return <div className="space-y-2" data-testid="antigravity-installation">
		<ExternalCliRow name="Antigravity" testid="antigravity-connection" hint="Allow CLI use across the app, including background tasks."
			enabled={enabled === true} disabled={enabled === undefined || saving} error={error} reload={reload}
			onToggle={next => void save({ enabled: next })} />
		{error && <p aria-hidden="true" className="text-xs text-error">{error}</p>}
		{enabled && <>
			<div className="flex flex-wrap items-center gap-3">
				<span role="status" className="text-xs text-muted-foreground">{checking ? "Checking…" : antigravityStatusLabel(status)}</span>
				{!signingIn && <Button type="button" size="xs" variant="outline" disabled={saving || checking} onClick={() => void read("refresh")} data-testid="antigravity-check-again">Check again</Button>}
				{signingIn ? <Button type="button" size="xs" variant="outline" disabled={saving} onClick={() => void save({ op: "cancel" })}>Cancel sign-in</Button>
					: status?.state === "meets-minimum" && status.catalogError && <Button type="button" size="xs" variant="outline" disabled={saving || checking} onClick={() => void save({ op: "login" })}>Sign in with Google</Button>}
			</div>
			{signingIn ? <p role="status" className="text-xs text-muted-foreground">Complete Google sign-in in the browser on the machine running LearnHarness.</p>
				: !checking && status?.catalogError && <p role="alert" className="text-xs text-error">{status.login === "failed" ? "Sign-in failed. Try again or sign in from your terminal." : status.catalogError}</p>}
			<AntigravitySetup />
		</>}
	</div>;
}
