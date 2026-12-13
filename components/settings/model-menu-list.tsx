"use client";

import { useEffect, useRef, useState } from "react";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, RefreshCw } from "lucide-react";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { ANTIGRAVITY_PROVIDER, CLAUDE_CODE_PROVIDER, CUSTOM_PROVIDER, subscriptionLabel, type CatalogProvider, type ModelCatalogEntry } from "@/src/core";
import { CATALOG_REFRESH_MESSAGES, formatProviderName, refreshRemoteModelCatalog } from "@/components/model-catalog";
import { formatTokens } from "@/components/usage-format";
import { useNarrowViewport } from "@/components/use-narrow-viewport";
import { SearchMenuList } from "./search-menu-list";
import { LoadingIndicator } from "@/components/braille-spinner";

export const MODEL_MENU_CLASS = "flex w-[40rem] flex-col overflow-hidden rounded-xl border border-border lh-menu-surface p-1 font-ui text-xs text-popover-foreground shadow-xl";
const optionClass = "flex w-full items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-left text-card-foreground hover:bg-row-hover aria-pressed:bg-row-selected focus-visible:outline-1 focus-visible:outline-ring disabled:opacity-60 max-md:min-h-11 max-md:px-3 max-md:text-sm";
const headingClass = "truncate px-2 py-1.5 text-xs font-medium text-muted-foreground";

function priceLabel(cost: ModelCatalogEntry["cost"]): string {
	if (!cost) return "Unpriced";
	const fmt = (n: number) => `$${n < 1 ? n.toFixed(2).replace(/0$/, "") : n.toFixed(2)}`;
	return `${fmt(cost.input)}/${fmt(cost.output)}`;
}

function ModelRow({ entry, selected }: { entry: ModelCatalogEntry; selected: boolean }) {
	const cli = entry.provider === CLAUDE_CODE_PROVIDER || entry.provider === ANTIGRAVITY_PROVIDER;
	const subscription = subscriptionLabel(`${entry.provider}:${entry.id}`);
	return <>
		<span className="flex w-full items-center gap-1.5">
			<span title={entry.name} className="min-w-0 truncate font-medium text-card-foreground">{entry.name}</span>
			{selected && <CheckIcon aria-hidden className="size-3 shrink-0 text-card-foreground" />}
			<span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground"
				title={subscription ? "Subscription connection" : cli ? `Billing is determined by your ${formatProviderName(entry.provider)} configuration; LearnHarness does not estimate it.` : entry.cost ? "USD per 1M tokens in/out" : "Price unavailable"}>
				{subscription ?? (cli ? "CLI billing" : priceLabel(entry.cost))}
			</span>
		</span>
		<span className="flex w-full items-center justify-between gap-2 text-xs text-muted-foreground">
			<span title={entry.id} className="truncate">{subscription ? `${subscription} (subscription)` : entry.provider} · {entry.id}</span>
			<span className="shrink-0 tabular-nums">{entry.contextWindow === null ? "—" : formatTokens(entry.contextWindow)}</span>
		</span>
	</>;
}

type ReasoningChoice = {
	effectiveLevel?: ThinkingLevel;
	onPick: (entry: ModelCatalogEntry, level: ThinkingLevel) => void;
};
type InheritedChoice = {
	label: string;
	modelName?: string;
	selected: boolean;
	onPick: () => void;
};

export interface ModelMenuProps {
	models: readonly ModelCatalogEntry[] | undefined;
	providers?: readonly Pick<CatalogProvider, "id" | "keyPresent">[];
	effectiveId: string | undefined;
	effectiveProvider?: string;
	onPick: (entry: ModelCatalogEntry) => void;
	reasoning?: ReasoningChoice;
	inherit?: InheritedChoice;
	vision?: boolean;
	disabled?: boolean;
	footer?: string;
	/** The fullscreen session sheet always shows the phone steps, including during SSR. */
	steps?: boolean;
}

/** Browsing a provider does not change a saved model. A model or reasoning
 * pick is reported to its owner with both coordinates. The phone advances
 * to reasoning only after the owner publishes the selected model. */
export function ModelMenuList({ models, providers, effectiveId, effectiveProvider, onPick, reasoning,
	inherit, vision, disabled, footer, steps = false }: ModelMenuProps) {
	const narrow = useNarrowViewport();
	const sequential = steps || narrow;
	const [path, setPath] = useState<{ provider: string; modelId?: string }>();
	// Keep the request pending even when a new query or provider hides the button.
	const [refreshState, setRefreshState] = useState<keyof typeof CATALOG_REFRESH_MESSAGES>();
	const refreshing = refreshState === "pending";
	async function refresh() {
		if (refreshing) return;
		setRefreshState("pending");
		try { setRefreshState(await refreshRemoteModelCatalog()); }
		catch { setRefreshState("failed"); }
	}
	const providerIds = [...new Set(providers
		? providers.filter(provider => provider.keyPresent).map(provider => provider.id)
		: models?.map(model => model.provider))].sort((a, b) => formatProviderName(a).localeCompare(formatProviderName(b)) || a.localeCompare(b));
	const browsed = path && providerIds.includes(path.provider) ? path : undefined;
	const provider = browsed?.provider ?? (effectiveProvider && providerIds.includes(effectiveProvider) ? effectiveProvider : providerIds[0]);
	const available = models?.filter(m => m.provider === provider && (!vision || m.input.includes("image") || m.provider === CUSTOM_PROVIDER.id));
	const current = available?.find(m => m.id === effectiveId && m.provider === effectiveProvider);
	const pickedForThinking = reasoning && !inherit?.selected && current && current.id === browsed?.modelId && current.supportedLevels.length > 0;
	const step = !browsed ? "providers" : pickedForThinking ? "thinking" : "models";
	const panelRef = useRef<HTMLElement>(null);
	const previousStep = useRef(step);
	useEffect(() => {
		if (sequential && previousStep.current !== step) panelRef.current?.focus({ preventScroll: true });
		previousStep.current = step;
	}, [step, sequential]);

	const selected = (entry: ModelCatalogEntry) => !inherit?.selected && entry.id === effectiveId && entry.provider === effectiveProvider;
	const pickModel = (entry: ModelCatalogEntry) => {
		setPath({ provider: entry.provider, modelId: entry.id });
		onPick(entry);
	};
	return <>
		<div data-lh-model-picker="" className={sequential ? "flex min-h-0 flex-col" : `grid min-h-0 ${reasoning ? "grid-cols-[9rem_minmax(0,1fr)_8rem]" : "grid-cols-[9rem_minmax(0,1fr)]"}`}>
			{(!sequential || step === "providers") && (
				<section ref={sequential ? panelRef : undefined} tabIndex={-1} aria-label="Providers"
					className="flex min-h-0 min-w-0 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1 outline-none md:max-h-80 md:border-r md:border-border/70">
					<div className={headingClass}>Providers</div>
					{providerIds.map(id => (
						<button type="button" key={id} data-testid={`model-provider-${id}`} aria-pressed={id === (sequential ? effectiveProvider : provider)}
							disabled={disabled} onClick={() => setPath({ provider: id })}
							className={optionClass}>
							<span className="min-w-0 break-words">{formatProviderName(id)}</span>
							{sequential && <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
						</button>
					))}
					{providerIds.length === 0 && (models ? (
						<p className="px-2 py-1.5 text-muted-foreground">No connected providers. Connect a model provider in Providers.</p>
					) : (
						<LoadingIndicator size="compact" label="Loading providers…" />
					))}
					{inherit && (
						<div className="mt-1 border-t border-border/70 pt-1">
							<button type="button" data-testid="model-inherit" aria-pressed={inherit.selected} disabled={disabled}
								onClick={() => { setPath(undefined); inherit.onPick(); }} className={optionClass}>
								<span className="flex min-w-0 flex-col">
									<span>{inherit.label}</span>
									{inherit.modelName && <span title={inherit.modelName} className="truncate text-xs text-muted-foreground">{inherit.modelName}</span>}
								</span>
								{inherit.selected && <CheckIcon aria-hidden className="size-3.5 shrink-0" />}
							</button>
						</div>
					)}
				</section>
			)}
			{sequential && step !== "providers" && (
				<div className="flex items-center gap-2 border-b border-border/70 py-1">
					<button type="button" disabled={disabled} aria-label={step === "models" ? "Back to providers" : "Back to models"}
						className="flex min-h-11 items-center gap-1 px-2 text-sm text-muted-foreground hover:text-foreground"
						onClick={() => setPath(step === "thinking" && provider ? { provider } : undefined)}>
						<ChevronLeftIcon aria-hidden className="size-4" /> Back
					</button>
					<span className="min-w-0 truncate text-sm font-medium">{step === "thinking" ? current?.name : provider && formatProviderName(provider)}</span>
				</div>
			)}
			{(!sequential || step === "models") && (
				<section aria-label="Models" tabIndex={-1} ref={sequential ? panelRef : undefined}
					className="flex min-h-0 min-w-0 flex-col p-2 outline-none [&_ul]:min-h-0 [&_ul]:overscroll-contain max-md:[&_input]:h-10 max-md:[&_input]:rounded-xl max-md:[&_input]:text-base max-md:[&_li_button]:min-h-11 max-md:[&_li_button]:text-sm">
					{(provider !== undefined || !models) && <SearchMenuList
						key={provider ?? ""}
						items={available}
						itemKey={m => m.id}
						searchTerms={m => [m.id, m.name]}
						compare={(a, b) => Number(b === current) - Number(a === current) || a.id.localeCompare(b.id)}
						prioritize={vision ? m => m.input.includes("image") : undefined}
						isSelected={selected}
						onPick={pickModel}
						autoFocus={!sequential}
						disabled={disabled}
						searchDisabled={false}
						searchTestid="model-search"
						listTestid="model-list"
						optionTestid={m => `model-option-${m.id.replace(/[^a-z0-9-]/gi, "_")}`}
						ariaLabel="Search models"
						placeholder="Search models…"
						loading="Loading models…"
						empty="No models match."
						emptyAction={(buttonRef, focusSearch) => <div className="mt-2 flex flex-col items-center gap-1">
							<button ref={buttonRef} type="button" data-testid="model-catalog-refresh" aria-label="Refresh model catalog" title="Refresh model catalog" aria-busy={refreshing} disabled={refreshing}
								onClick={() => { focusSearch(); void refresh(); }}
								onKeyDown={(event) => {
									if (event.key !== "ArrowUp") return;
									event.preventDefault();
									event.stopPropagation();
									focusSearch();
								}}
								className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent focus-visible:bg-accent disabled:opacity-60">
								<RefreshCw aria-hidden="true" className={`size-3 ${refreshing ? "animate-spin" : ""}`} />
								Refresh
							</button>
							{refreshState && <span role="status" className={`text-xs ${refreshState === "failed" ? "text-destructive" : ""}`}>{CATALOG_REFRESH_MESSAGES[refreshState]}</span>}
						</div>}
						// Only result rows are skipped by the picker Tab loop, not Refresh.
						wrapList={list => <div className="contents" data-lh-model-results="">{list}</div>}
						renderItem={m => <ModelRow entry={m} selected={selected(m)} />}
					/>}
				</section>
			)}
			{reasoning && (!sequential || step === "thinking") && (
				<section aria-label="Thinking" tabIndex={-1} ref={sequential ? panelRef : undefined}
					className="flex min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain p-1 outline-none md:max-h-80 md:border-l md:border-border/70">
					<div className={headingClass}>Thinking</div>
					<ThinkingMenuList levels={current?.supportedLevels ?? []} effectiveLevel={reasoning.effectiveLevel}
						disabled={disabled} onPick={level => { if (current) reasoning.onPick(current, level); }}
						empty={current ? "No thinking levels." : "Choose a model."} />
				</section>
			)}
		</div>
		{footer && <div className="mt-1 shrink-0 border-t px-2 py-1.5 text-xs text-muted-foreground">{footer}</div>}
	</>;
}

/** The level list also appears on its own when a Thinking trigger opens it. */
export function ThinkingMenuList<T extends string>({
	levels, effectiveLevel, onPick, disabled, loading = false, empty,
}: {
	levels: readonly T[];
	effectiveLevel: string | undefined;
	onPick: (level: T) => void;
	disabled?: boolean;
	loading?: boolean;
	empty?: string;
}) {
	return <>
		{loading ? (
			<LoadingIndicator size="compact" label="Loading…" />
		) : levels.length === 0 ? (
			<div className="px-2 py-2 text-xs text-muted-foreground">{empty ?? "No thinking levels."}</div>
		) : levels.map(level => (
			<button key={level} type="button" data-testid={`thinking-option-${level}`} disabled={disabled}
				onClick={() => onPick(level)} aria-pressed={level === effectiveLevel} className={optionClass}>
				<span>{level}</span>
				{level === effectiveLevel && <span aria-hidden>✓</span>}
			</button>
		))}
	</>;
}
