"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useMobileComposerLayout } from "./mobile-composer-layout";

export const DockSettingsContext = createContext<ReactNode>(null);

export function DockInputSettings() {
	return useContext(DockSettingsContext);
}

export const dockFieldFrame = "rounded-[24px] border border-border bg-composer transition-colors focus-within:border-ring/50";
export function DockFieldRow({ value, recording, plain, children }: { value: string; recording?: boolean; plain?: boolean; children: ReactNode }) {
	const layout = useMobileComposerLayout<HTMLDivElement>(value, !recording && !plain, { desktopStacked: !recording && !plain });
	return <div {...layout} className={plain ? undefined : "flex min-h-12 items-end gap-0.5 px-1.5 py-0.5"}>{children}</div>;
}
export const dockFieldInput = "field-sizing-content lh-input max-h-32 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2.5 py-2.5 leading-6 outline-none placeholder:text-muted-foreground";
export const dockFieldActions = "flex shrink-0 items-center gap-0.5";
export const dockSubmitButton = "size-11 shrink-0 rounded-full bg-transparent p-0 hover:bg-transparent disabled:opacity-100";
