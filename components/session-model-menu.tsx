"use client";

import { useState, type ReactNode, type RefObject } from "react";
import { CheckIcon, ChartNoAxesColumnIcon } from "lucide-react";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { resolveModelSpeed, supportedModelSpeeds, type ModelCatalogEntry, type ModelSpeed } from "@/src/core";
import { MenuShell } from "./menu-shell";
import { usePopoverDismiss } from "./popover-dismiss";
import { SearchMenuList } from "./settings/search-menu-list";
import { SPEED_LABEL } from "./settings/speed-menu";
import { THINKING_LABEL } from "./thinking-default";
import type { MobileSessionSheetBodyProps } from "./mobile-session-sheet";
import { formatProviderName } from "./model-catalog";
import { prettyModel } from "./usage-format";

type Props = Pick<MobileSessionSheetBodyProps, "chatId" | "strongOption" | "models" | "effectiveId" | "effectiveProvider" | "effectiveLevel" |
	"levels" | "speedValue" | "inheritedSpeed" | "error" | "onPickModel" | "onPickThinking" | "onPickSpeed"> & {
	anchorRef: RefObject<HTMLButtonElement | null>;
	onClose: () => void;
	pending: boolean;
	stats?: ReactNode;
};

const menuId = "session-model-menu";

export function SessionModelMenu({
	anchorRef, onClose, pending, chatId, strongOption, models, effectiveId, effectiveProvider, effectiveLevel,
	levels, speedValue, inheritedSpeed, error, onPickModel, onPickThinking, onPickSpeed, stats,
}: Props) {
	const [showStats, setShowStats] = useState(false);
	const [providerFilter, setProviderFilter] = useState("");
	usePopoverDismiss(anchorRef, true, onClose, { panelTestid: menuId });
	const providers = [...new Set(models?.map(model => model.provider))].sort();
	const filtered = providerFilter && providers.includes(providerFilter) ? models?.filter(model => model.provider === providerFilter) : models;
	const choices: (ModelCatalogEntry | "strong")[] | undefined = filtered && (strongOption ? ["strong", ...filtered] : [...filtered]);
	const selected = (choice: ModelCatalogEntry | "strong") => choice === "strong" ? !!strongOption?.selected
		: !strongOption?.selected && choice.provider === effectiveProvider && choice.id === effectiveId;
	const name = (choice: ModelCatalogEntry | "strong") => choice === "strong" ? "Use Strong" : choice.name;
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
		<MenuShell anchorRef={anchorRef} testid={menuId} preferredSide="up" align="right"
			menuClass="flex w-[31rem] flex-col rounded-xl border border-border lh-menu-surface text-sm text-popover-foreground shadow-xl"
			onClose={reason => {
				onClose();
				if (reason === "escape") anchorRef.current?.focus({ preventScroll: true });
				return "closed";
			}}>
			<div role="dialog" aria-busy={pending} aria-label={chatId ? "Session settings" : "Model & options"} className="flex min-h-0 flex-col">
				{error && <p role="alert" className="shrink-0 px-3 pt-2 text-xs text-destructive">{error}</p>}
				{showStats && stats ? <div className="min-h-0 overflow-y-auto p-3">{stats}</div> : (
					<div className="grid min-h-0 grid-cols-[minmax(0,1fr)_10rem]">
						<div className="flex min-h-0 min-w-0 flex-col p-2 [&_ul]:max-h-60 [&_ul]:overscroll-contain [&_input]:shrink-0">
							<SearchMenuList
								items={choices} itemKey={m => m === "strong" ? m : `${m.provider}/${m.id}`} isSelected={selected}
								onPick={m => m === "strong" ? strongOption?.onPick() : onPickModel(m)}
								prioritize={m => m === "strong"} disabled={pending}
								searchTerms={m => m === "strong" ? ["Use Strong", strongOption?.modelName ?? ""] : [m.name, m.id, m.provider, formatProviderName(m.provider)]}
								compare={(a, b) => Number(selected(b)) - Number(selected(a)) || name(a).localeCompare(name(b))}
								searchTestid="session-model-search" listTestid="session-model-list"
								optionTestid={m => m === "strong" ? "session-model-strong" : `session-model-${m.provider}-${m.id}`} ariaLabel="Search models" placeholder="Search models…"
								loading="Loading models…" empty={models?.length === 0 ? "Add a provider in Settings to choose a model." : "No models match."}
								renderItem={m => (
									<span className="flex w-full items-center gap-2">
										<span className="min-w-0 flex-1 truncate" title={m === "strong" ? strongOption?.modelName : m.id}>{name(m)}</span>
										{m === "strong" && <span className="truncate text-xs text-muted-foreground">{strongOption?.modelName}</span>}
										{m !== "strong" && providers.length > 1 && !providerFilter && <span className="truncate text-xs text-muted-foreground">{formatProviderName(m.provider)}</span>}
										{selected(m) && <CheckIcon aria-label="Selected" className="size-3.5 shrink-0" />}
									</span>
								)}
							/>
							{providers.length > 1 && (
								<select aria-label="Filter by provider" value={providers.includes(providerFilter) ? providerFilter : ""}
									onChange={event => setProviderFilter(event.target.value)}
									className="mt-1 shrink-0 rounded-md bg-popover px-2 py-1 text-xs text-muted-foreground">
									<option value="">All providers</option>
									{providers.map(provider => <option key={provider} value={provider}>{formatProviderName(provider)}</option>)}
								</select>
							)}
						</div>
						<section aria-label="Thinking" className="flex min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain border-l border-border/70 p-2">
							<div className="mb-1 px-2 py-1 text-xs font-medium text-muted-foreground">Thinking</div>
							{levels.length ? levels.map(level => (
								<button type="button" key={level} disabled={pending} data-testid={`session-thinking-${level}`}
									aria-pressed={level === effectiveLevel} onClick={() => onPickThinking(level as ThinkingLevel)}
									className="flex shrink-0 items-center justify-between rounded-md px-2 py-1.5 text-left hover:bg-row-hover aria-pressed:bg-row-selected">
									{THINKING_LABEL[level] ?? level}
									{level === effectiveLevel && <CheckIcon aria-hidden className="size-3.5" />}
								</button>
							)) : <p className="px-2 py-1 text-xs text-muted-foreground">{effectiveId ? `${prettyModel(effectiveId)} has no thinking levels.` : "Choose a model."}</p>}
						</section>
					</div>
				)}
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
