"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AntigravityStatus } from "@/src/core";
import { useNotifyHub } from "@/components/server-events";
import { notifySettingsSaved } from "@/components/settings-signal";
import { ExternalCliRow } from "./external-cli-row";

const states: ReadonlySet<AntigravityStatus["state"]> = new Set([
	"disabled", "checking", "connected", "signing_in", "cli_missing", "acp_unsupported", "auth_required",
	"quota", "incompatible", "timeout", "unavailable",
]);
type ToggleCommand = { op: "connect" | "disconnect" };

async function requestStatus(signal: AbortSignal, command?: ToggleCommand): Promise<AntigravityStatus> {
	const response = await fetch("/api/antigravity", {
		method: command ? "POST" : "GET", cache: "no-store", signal,
		headers: { "x-learnharness-antigravity": "1", ...(command && { "Content-Type": "application/json" }) },
		...(command && { body: JSON.stringify(command) }),
	});
	if (!response.ok) throw new Error("Antigravity control unavailable");
	const value = await response.json() as AntigravityStatus;
	if (!value || !states.has(value.state) || typeof value.enabled !== "boolean"
		|| typeof value.allowBackgroundUse !== "boolean" || !Number.isSafeInteger(value.modelCount) || value.modelCount < 0) {
		throw new Error("Invalid Antigravity status");
	}
	return value;
}

export function AntigravityConnection() {
	const hub = useNotifyHub();
	const [status, setStatus] = useState<AntigravityStatus>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const previous = useRef<AntigravityStatus>(undefined);
	const reader = useRef<AbortController>(undefined);
	const writer = useRef<AbortController>(undefined);

	const read = useCallback(async () => {
		if (writer.current) return;
		reader.current?.abort();
		const controller = new AbortController();
		reader.current = controller;
		try {
			const next = await requestStatus(controller.signal);
			if (controller.signal.aborted) return;
			const last = previous.current;
			previous.current = next;
			setStatus(next);
			setError(undefined);
			if (last && (last.state !== next.state || last.modelCount !== next.modelCount || last.allowBackgroundUse !== next.allowBackgroundUse)) {
				notifySettingsSaved("keys");
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not load the Antigravity connection.");
		} finally {
			if (reader.current === controller) reader.current = undefined;
		}
	}, []);
	useEffect(() => {
		void read();
		const off = hub?.subscribe("subscriptions-changed", () => void read());
		const offResync = hub?.onResync(context => { if (context.full) void read(); });
		return () => { reader.current?.abort(); writer.current?.abort(); off?.(); offResync?.(); };
	}, [hub, read]);
	useEffect(() => {
		if (status?.state !== "signing_in") return;
		const timer = setInterval(() => { if (!reader.current) void read(); }, 2000);
		return () => clearInterval(timer);
	}, [status?.state, read]);

	async function send(command: ToggleCommand) {
		if (writer.current) return;
		reader.current?.abort();
		const controller = new AbortController();
		writer.current = controller;
		setError(undefined);
		setBusy(true);
		try {
			const next = await requestStatus(controller.signal, command);
			if (controller.signal.aborted) return;
			previous.current = next;
			setStatus(next);
			notifySettingsSaved("keys");
		} catch {
			if (!controller.signal.aborted) setError("Could not update the Antigravity connection. Try again.");
			return;
		} finally {
			if (writer.current === controller) writer.current = undefined;
			if (!controller.signal.aborted) setBusy(false);
		}
		// Another browser can change the connection while this reply is in flight.
		if (!controller.signal.aborted) void read();
	}

	return <ExternalCliRow name="Antigravity" testid="antigravity-connection"
		enabled={status?.enabled === true} disabled={!status || busy} error={error} reload={read}
		onToggle={enabled => void send({ op: enabled ? "connect" : "disconnect" })} />;
}
