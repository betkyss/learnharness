"use client";

import { useState, type ReactNode, type RefObject } from "react";
import { ChartNoAxesColumnIcon } from "lucide-react";
import { resolveModelSpeed, supportedModelSpeeds, type ModelSpeed } from "@/src/core";
import { MenuShell } from "./menu-shell";
import { usePopoverDismiss } from "./popover-dismiss";
import { MODEL_MENU_CLASS, ModelMenuList, type ModelMenuProps } from "./settings/model-menu";
import { SPEED_LABEL } from "./settings/speed-menu";

export interface SessionMenuProps {
	modelMenu: ModelMenuProps;
	chatId?: string;
	speedValue: ModelSpeed | undefined;
	inheritedSpeed: ModelSpeed | undefined;
	pending: boolean;
	error: string | null;
	onPickSpeed: (speed: ModelSpeed) => void;
}

type Props = SessionMenuProps & {
	anchorRef: RefObject<HTMLButtonElement | null>;
	onClose: () => void;
	stats?: ReactNode;
};

const menuId = "session-model-menu";

export function SessionModelMenu({
	anchorRef, onClose, pending, chatId, modelMenu, speedValue, inheritedSpeed, error, onPickSpeed, stats,
}: Props) {
	const [showStats, setShowStats] = useState(false);
	usePopoverDismiss(anchorRef, true, onClose, { panelTestid: menuId });
	const { effectiveProvider, effectiveId } = modelMenu;
	const speeds = supportedModelSpeeds(effectiveProvider ?? "", effectiveId ?? "");
	const speed = resolveModelSpeed(effectiveProvider ?? "", effectiveId ?? "", speedValue ?? inheritedSpeed);
	const speedButton = (value: ModelSpeed, label: string, active: boolean) => (
		<button key={value} type="button" disabled={pending} aria-pressed={active}
			data-testid={`session-speed-${value}`} onClick={() => onPickSpeed(value)}
			title={label}
			className="rounded-md px-2 py-1 text-muted-foreground hover:bg-row-hover hover:text-foreground aria-pressed:bg-row-selected aria-pressed:text-foreground">
			{label}
		</button>
	);
	return (
		<MenuShell anchorRef={anchorRef} testid={menuId} preferredSide="up" align="right" pending={pending}
			menuClass={MODEL_MENU_CLASS}
			onClose={reason => {
				onClose();
				if (reason === "escape") anchorRef.current?.focus({ preventScroll: true });
				return "closed";
			}}>
			<div role="dialog" data-lh-model-picker="" aria-busy={pending} aria-label={chatId ? "Session settings" : "Model & options"} className="flex min-h-0 flex-col">
				{error && <p role="alert" className="shrink-0 px-3 pt-2 text-xs text-destructive">{error}</p>}
				{showStats && stats
					? <div className="min-h-0 overflow-y-auto p-3">{stats}</div>
					: <ModelMenuList {...modelMenu} disabled={pending} />}
				{(stats || speeds.length > 0) && (
					<div className="flex shrink-0 items-center gap-1 border-t border-border/70 p-1.5 text-xs">
						{!showStats && speeds.length > 0 && (
							<div role="group" aria-label="Speed" className="flex flex-wrap gap-0.5">
								{speeds.map(value => speedButton(value, SPEED_LABEL[value], speed === value))}
							</div>
						)}
						{stats && <button type="button" aria-expanded={showStats} onClick={() => setShowStats(!showStats)}
							className="ml-auto flex items-center gap-1.5 rounded-md px-2 py-1 text-muted-foreground hover:bg-row-hover hover:text-foreground">
							<ChartNoAxesColumnIcon aria-hidden className="size-3.5" />{showStats ? "Back to models" : "Stats"}
						</button>}
					</div>
				)}
			</div>
		</MenuShell>
	);
}
