"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AntigravityCommand, AntigravityStatus } from "@/src/core";
import { useNotifyHub } from "@/components/server-events";
import { notifySettingsSaved } from "@/components/settings-signal";
import { Button } from "@/components/ui/button";
import { Toggle } from "./controls";

const labels: Record<AntigravityStatus["state"], string> = {
	disabled: "Disconnected", checking: "Checking connection…", connected: "Connected",
	signing_in: "Waiting for Google sign-in", cli_missing: "Antigravity CLI not found",
	acp_unsupported: "Antigravity CLI needs an update", auth_required: "Google sign-in required",
	quota: "Antigravity quota reached", incompatible: "The CLI could not configure a Gemini session",
	timeout: "The CLI timed out", unavailable: "Antigravity is unavailable",
};
const buttonStyle = "cursor-pointer max-md:min-h-9 max-md:px-3 disabled:cursor-not-allowed";

async function requestStatus(signal: AbortSignal, command?: AntigravityCommand): Promise<AntigravityStatus> {
	const response = await fetch("/api/antigravity", {
		method: command ? "POST" : "GET", cache: "no-store", signal,
		headers: { "x-learnharness-antigravity": "1", ...(command && { "Content-Type": "application/json" }) },
		...(command && { body: JSON.stringify(command) }),
	});
	if (!response.ok) throw new Error("Antigravity control unavailable");
	const value = await response.json() as AntigravityStatus;
	if (!value || !Object.hasOwn(labels, value.state) || typeof value.enabled !== "boolean"
		|| typeof value.allowBackgroundUse !== "boolean" || !Number.isSafeInteger(value.modelCount) || value.modelCount < 0) {
		throw new Error("Invalid Antigravity status");
	}
	return value;
}

export function AntigravityConnection() {
	const hub = useNotifyHub();
	const [status, setStatus] = useState<AntigravityStatus>();
	const [busy, setBusy] = useState<AntigravityCommand["op"]>();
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

	async function send(command: AntigravityCommand) {
		if (writer.current) return;
		reader.current?.abort();
		const controller = new AbortController();
		writer.current = controller;
		setError(undefined);
		setBusy(command.op);
		try {
			const next = await requestStatus(controller.signal, command);
			if (controller.signal.aborted) return;
			previous.current = next;
			setStatus(next);
			notifySettingsSaved("keys");
		} catch {
			if (!controller.signal.aborted) setError("Could not update the Antigravity connection. Check its status and try again.");
			return;
		} finally {
			if (writer.current === controller) writer.current = undefined;
			if (!controller.signal.aborted) setBusy(undefined);
		}
		// Another browser can change the connection while this reply is in flight.
		if (!controller.signal.aborted) void read();
	}

	const checking = busy === "connect" || busy === "refresh";
	return <div className="space-y-2" data-testid="antigravity-connection">
		<div className="flex flex-wrap items-center gap-3">
			{status?.enabled ? <>
				<span className="font-ui text-sm text-foreground">Antigravity</span>
				<span role="status" className="text-xs text-muted-foreground">
					{checking ? labels.checking : labels[status.state]}
					{!checking && status.state === "connected" && ` · ${status.modelCount} Gemini model${status.modelCount === 1 ? "" : "s"}`}
				</span>
				{status.state === "auth_required" && <Button type="button" size="xs" variant="outline" className={buttonStyle} disabled={!!busy} onClick={() => void send({ op: "login" })}>Sign in with Google</Button>}
				{status.state === "signing_in"
					? <Button type="button" size="xs" variant="outline" className={buttonStyle} disabled={!!busy} onClick={() => void send({ op: "cancel" })}>Cancel sign-in</Button>
					: <Button type="button" size="xs" variant="outline" className={buttonStyle} disabled={!!busy} onClick={() => void send({ op: "refresh" })}>Check again</Button>}
				<Button type="button" size="xs" variant="ghost" className={buttonStyle} disabled={!!busy} onClick={() => void send({ op: "disconnect" })}>Disconnect</Button>
			</> : <Button type="button" size="xs" variant="outline" className={buttonStyle} disabled={!status || !!busy} onClick={() => void send({ op: "connect" })}>
				{checking ? "Checking Antigravity…" : "Connect Antigravity"}
			</Button>}
		</div>
		{status?.state === "cli_missing" && <p className="text-xs text-muted-foreground">
			Install Antigravity CLI on the machine running LearnHarness, then select Check again.{" "}
			<a href="https://antigravity.google/docs/getting-started/" target="_blank" rel="noreferrer" className="underline">Installation guide</a>
		</p>}
		{(status?.state === "acp_unsupported" || status?.state === "incompatible") && <p className="text-xs text-muted-foreground">
			Run <code>agy update</code> on the machine running LearnHarness, then select Check again.
		</p>}
		{status?.state === "auth_required" && <p className="text-xs text-muted-foreground">
			Google sign-in opens on the machine running LearnHarness. To sign in from a terminal or over SSH, run <code>agy</code> there,
			sign in with your personal Google account and select Check again here.{" "}
			<a href="https://antigravity.google/docs/install/" target="_blank" rel="noreferrer" className="underline">Sign-in guide</a>
		</p>}
		{status?.state === "signing_in" && <p className="text-xs text-muted-foreground">
			Finish Google sign-in in the browser on the machine running LearnHarness. If no browser opens, cancel sign-in and run <code>agy</code> in a terminal there.
		</p>}
		{status?.state === "quota" && <p className="text-xs text-muted-foreground">Select Check again after your Antigravity quota resets.</p>}
		{status?.enabled && (status.state === "connected" || status.allowBackgroundUse) && <div className="flex items-center gap-2 text-xs text-foreground">
			<Toggle label="Allow Antigravity background use" checked={status.allowBackgroundUse} disabled={!!busy} onChange={enabled => void send({ op: "consent", enabled })} />
			<span>Allow background use <span className="block text-muted-foreground">Helper agents and automatic follow-ups can use your Antigravity quota.</span></span>
		</div>}
		{error && <p role="alert" className="text-xs text-error">
			{error} <button type="button" className="underline" disabled={!!busy} onClick={() => void read()}>Retry</button>
		</p>}
	</div>;
}
