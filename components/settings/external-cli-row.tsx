"use client";

import { useEffect } from "react";
import { SettingsRow, Toggle } from "./controls";

/** A saved permission, not an installation or account-status indicator. */
export function ExternalCliRow({ name, hint, testid, enabled, disabled, onToggle, error, reload }: {
	name: string; hint?: string; testid: string; enabled: boolean; disabled: boolean; onToggle: (enabled: boolean) => void;
	error?: string | null; reload: () => void;
}) {
	// Recover from a failed read without a second action or a settings dialog.
	useEffect(() => {
		if (!error) return;
		window.addEventListener("online", reload);
		window.addEventListener("focus", reload);
		return () => { window.removeEventListener("online", reload); window.removeEventListener("focus", reload); };
	}, [error, reload]);
	return <SettingsRow label={name} hint={hint} testid={testid}>
		<Toggle label={name} checked={enabled} disabled={disabled} onChange={onToggle} />
		{error && <span role="alert" className="sr-only">{error}</span>}
	</SettingsRow>;
}
