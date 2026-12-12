"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { LoadingIndicator } from "@/components/braille-spinner";
import { fuzzyScore } from "@/src/core";

/** The model picker's search, arrow-walk, row styling and scrolling machine.
 * Models and dictation languages supply only their catalog and row content.
 * The caller owns the shared MenuShell and dismissal behavior. */
export function SearchMenuList<T>({
	items, itemKey, searchTerms, compare, prioritize, isSelected, onPick, renderItem,
	searchTestid, listTestid, optionTestid, placeholder, ariaLabel, loading, empty, emptyAction, wrapList,
	disabled = false, searchDisabled = disabled, autoFocus = true,
}: {
	items: readonly T[] | undefined;
	itemKey: (item: T) => string;
	searchTerms: (item: T) => string[];
	compare?: (a: T, b: T) => number;
	/** Optional grouping key: items it answers true for sort ahead of the
	 *  rest, fuzzy rank still deciding within each group (a stable partition,
	 *  never a filter — nothing is hidden). */
	prioritize?: (item: T) => boolean;
	isSelected: (item: T) => boolean;
	onPick: (item: T) => void;
	renderItem: (item: T) => ReactNode;
	searchTestid: string;
	listTestid: string;
	optionTestid: (item: T) => string;
	placeholder: string;
	ariaLabel?: string;
	loading?: string;
	empty: string;
	/** Optional button under the no-match line. Down enters it and the
	 *  caller can return focus to search without a native Tab traversal. */
	emptyAction?: (buttonRef: RefObject<HTMLButtonElement | null>, focusSearch: () => void) => ReactNode;
	/** Lets the model picker mark the rows (but not the empty action) as arrow-navigated. */
	wrapList?: (list: ReactNode) => ReactNode;
	disabled?: boolean;
	searchDisabled?: boolean;
	autoFocus?: boolean;
}) {
	const [query, setQuery] = useState("");
	const [menuIdx, setMenuIdx] = useState<number | null>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const emptyActionRef = useRef<HTMLButtonElement>(null);
	const listRef = useRef<HTMLUListElement>(null);
	const focusSearch = () => searchRef.current?.focus();

	useEffect(() => { if (autoFocus) searchRef.current?.focus(); }, [autoFocus]);
	useEffect(() => {
		if (menuIdx === null) return;
		listRef.current?.querySelector(`[data-idx="${menuIdx}"]`)?.scrollIntoView({ block: "nearest" });
	}, [menuIdx]);

	const results = useMemo(() => (items ?? [])
		.map((item) => ({ item, score: fuzzyScore(query, ...searchTerms(item)) }))
		.filter((result) => result.score !== null)
		.sort(
			(a, b) =>
				(prioritize ? Number(prioritize(b.item)) - Number(prioritize(a.item)) : 0) ||
				b.score! - a.score! ||
				(compare?.(a.item, b.item) ?? 0),
		)
		.map(({ item }) => item), [items, query, searchTerms, prioritize, compare]);

	const list = <ul ref={listRef} data-testid={listTestid} className="flex max-h-72 flex-col overflow-y-auto px-1">
		{results.map((item, i) => <li key={itemKey(item)}>
			<button
				type="button"
				data-testid={optionTestid(item)}
				data-idx={i}
				disabled={disabled}
				aria-pressed={isSelected(item)}
				onClick={() => onPick(item)}
				className={`flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left outline-none transition-colors hover:bg-row-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring ${
					i === menuIdx ? "bg-row-selected ring-1 ring-inset ring-border" : ""
				}${isSelected(item) && i !== menuIdx ? " bg-row-selected" : ""}`}
			>{renderItem(item)}</button>
		</li>)}
	</ul>;

	return <>
		<input
			type="text"
			ref={searchRef}
			data-testid={searchTestid}
			aria-label={ariaLabel}
			value={query}
			disabled={searchDisabled}
			onChange={(event) => { setQuery(event.target.value); setMenuIdx(null); }}
			onKeyDown={(event) => {
				if (event.key === "ArrowDown" || event.key === "ArrowUp") {
					event.preventDefault();
					event.stopPropagation();
					if (disabled) return;
					if (results.length === 0) {
						const action = emptyActionRef.current;
						if (event.key === "ArrowDown" && action && !action.disabled) action.focus();
						return;
					}
					setMenuIdx((i) => event.key === "ArrowDown"
						? Math.min((i ?? -1) + 1, results.length - 1)
						: Math.max((i ?? results.length) - 1, 0));
				} else if (event.key === "Enter") {
					const chosen = results[menuIdx ?? 0];
					if (!disabled && chosen !== undefined) {
						event.preventDefault();
						event.stopPropagation();
						onPick(chosen);
					}
				}
			}}
			placeholder={placeholder}
			className="lh-input mb-1.5 w-full rounded-lg border border-control-edge bg-control px-2 py-1.5 text-foreground outline-none focus:ring-1 focus:ring-ring"
		/>
		{!items && loading && <LoadingIndicator size="compact" label={loading} />}
		{items && results.length === 0 && <div className="px-2 py-3 text-center text-muted-foreground">{empty}{!disabled && emptyAction?.(emptyActionRef, focusSearch)}</div>}
		{wrapList ? wrapList(list) : list}
	</>;
}
