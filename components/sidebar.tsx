"use client";

import { startTransition, useOptimistic, createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { preloadCachedTranscript, SessionPending } from "./session-pending";
import { CHAT_REVEAL_FALLBACK_MS, isRouteContentReadyForReveal } from "./chat-open-transition";
import { clampScrollTop, readSidebarScrollTop, writeSidebarScrollTop } from "./sidebar-scroll-persistence";
import { MenuShell } from "@/components/menu-shell";
import { DeleteFolderDialog, DeleteSessionDialog, folderDeleteCopy, type DeleteDialogCopy } from "@/components/delete-session-dialog";
import { SessionKindIcon, useKindCatalog } from "@/components/session-kind-icon";
import { isPluginSessionKindId } from "@/src/core";
import { matchesSessionFilter, recordOfKind, sessionFilters, sessionKindOf, type CatalogSessionKind, type SessionFilter } from "@/components/session-kind-catalog";
import { clearOpeningPrompt } from "@/components/opening-prompt";
import type { ChatDeleteMode, ThemeMode } from "@/src/core";
import { DumbbellIcon, FolderPlusIcon, MoreHorizontalIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, PlusIcon, SearchIcon, SettingsIcon, XIcon } from "lucide-react";
import { ActivitySection } from "@/components/activity-dock";
import { CoverageMenuBlock } from "@/components/extraction-coverage";
import { LhMark } from "@/components/lh-mark";
import { BrailleSpinner, LoadingIndicator } from "@/components/braille-spinner";
import { KeyboardShortcuts } from "@/components/keyboard-shortcuts";
import { keepShortcutsAcrossLaunches } from "@/components/saved-shortcuts";
import { SettingsDialogProvider, useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { buildSessionTree, flattenSessionTree, folderDeletionScope, placementOf, type FolderDeletionScope, type SessionTreeNode, type SourceOrganization } from "@/src/core";
import { useSourceDirectory } from "@/components/source-directory";
import { NewFolderRow, SidebarFolderRow, SidebarFolderRule, SIDEBAR_COMPACT_ROW, sidebarNameFont, sidebarRail, sidebarRowBox, useOpenFolders, useSidebarDrop } from "@/components/sidebar-folders";
import { useAppearance } from "@/components/settings/appearance";
import { SourceDragRow } from "@/components/source-folder-tree";
import { OverlayScrollArea } from "@/components/overlay-scroll";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { ChatListItem } from "@/src/core";
import { kbdEventForAction } from "@/src/core";
import { notifySettingsSaved } from "@/components/settings-signal";
import { canSpeculativelyPrefetch, getSwrData, prefetchChatTail, setSwrData, SWR_KEYS, useCachedChatList } from "@/components/client-swr";
import { PluginWidgets } from "@/components/plugins";
import { PluginSidebarActions } from "@/components/plugin-chrome";
import { HostContentRootContext, HostRouteLifetimeProvider } from "@/components/host-content-root";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { InteractionLayersProvider, useInteractionLayers, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { StartupMessage, type StartupMessageOffer } from "@/components/startup-message";

/**
 * Toggleable sidebar — NOT a modal drawer: no backdrop, no focus theft. It
 * sits inline next to the content and can stay open while working in a
 * session. Open state persists across pages (provider lives in the root
 * layout) and across reloads (localStorage).
 */

const STORAGE_KEY = "lh:sidebar-open";

/*
 * Narrow-window behavior (owner, 2026-09-17): below SIDEBAR_AUTOCLOSE the
 * sidebar would squeeze the page below the 640px window floor (the two
 * numbers compose: 640 + 288 sidebar = 928), so it auto-closes — and
 * auto-RESTORES when the window widens again (owner choice: the sidebar
 * pops back, not a manual re-open). The whole behavior is one expression:
 * rendered = pref && !narrow, where pref is the persisted user choice.
 * Manual closes persist and stay closed; auto-close does not touch the
 * preference. Opening the sidebar while narrow asks the Electron shell to
 * widen the window to the threshold (window.lh.expandWindow, IPC in
 * electron/main.cjs) — the resize listener flips `narrow` and the sidebar
 * appears. In the plain browser there is no window to widen and no
 * suppression — a narrow tab opens the sidebar if the user says so.
 *
 * Mirrors SIDEBAR_AUTOCLOSE in electron/main.cjs — keep in sync.
 */
import type { ChatGPTControlBridge, NativeSubscriptionControlBridge } from "@/src/core";
import type { UpdateState } from "@/components/settings/update-settings.tsx";
import { FilePathDropZone } from "@/components/file-path-drop-zone";
import { isMobileTouchViewport, type MobileViewportWindowLike } from "@/components/use-narrow-viewport";
import type { DesktopUIPreferences } from "@/components/ui-preferences";
export const SIDEBAR_AUTOCLOSE = 928;

/** True when the sidebar must stay in overlay-drawer mode: narrow browser windows
 *  (< SIDEBAR_AUTOCLOSE) OR touch phones rotated to landscape (e.g. 932×430 iPhone
 *  Pro Max where width >= 928px), so rotating a phone never auto-opens the inline sidebar. */
export function isSidebarOverlayViewport(win: MobileViewportWindowLike, isElectron = false): boolean {
	if (isElectron) return win.innerWidth < SIDEBAR_AUTOCLOSE;
	return win.innerWidth < SIDEBAR_AUTOCLOSE || isMobileTouchViewport(win);
}

// Module scope, guarded for SSR (the server has no navigator).
const IS_ELECTRON = typeof navigator !== "undefined" && navigator.userAgent.includes("Electron");

// At module scope, so saved shortcuts are in place before anything takes a key.
if (typeof window !== "undefined") keepShortcutsAcrossLaunches(window);

declare global {
	interface Window {
		/** Preload bridge (electron/preload.cjs) — Electron only, absent in the browser. */
		lh?: {
			/** Read-only host OS; determines the native-control gutter. */
			platform?: string;
			/** Resolve an OS-backed File without copying/uploading its contents. */
			getPathForFile?: (file: File) => string;
			/** Choose one original directory path, without reading its contents. */
			chooseAttachmentFolder?: () => Promise<string | null>;
			/** Open only the app-owned community plugins directory. */
			openPluginsFolder?: () => Promise<void>;
			/** Host-owned device UI preferences. Not a plugin API. */
			uiPreferences?: DesktopUIPreferences;
			/** External Next desktop-dev uses the server's web connections. */
			subscriptionTransport?: "desktop" | "web";
			openSubscriptionBrowser?: (action: string) => Promise<void>;
			chatgpt?: ChatGPTControlBridge;
			subscriptions?: NativeSubscriptionControlBridge;
			/** Optional minimum viewport width in CSS pixels; no argument keeps the sidebar behavior. */
			expandWindow: (minimumCssWidth?: number) => void;
			/** Native chrome follows the active theme (theme wave): main sets
			 *  themeSource and repaints the window background / overlay. */
			setAppearance?: (a: { mode: ThemeMode; background: string }) => void;
			/** The zoom truth (owner round 7): subscribes to "lh:zoom" pushes; returns unsubscribe. */
			onZoom?: (cb: (factor: number) => void) => () => void;
			getZoom?: () => Promise<number>;
			/** Observational update events and a snapshot for late subscribers. */
			onUpdateStatus?: (cb: (status: UpdateState) => void) => () => void;
			getUpdateState?: () => Promise<UpdateState>;
			/** Explicit manual check also downloads and stages available updates. */
			checkForUpdates?: () => Promise<void>;
			installUpdate?: () => void;
			onOpenSettings?: (cb: (section: string) => void) => () => void;
			takeStartupMessage?: () => Promise<StartupMessageOffer | null>;
			dismissStartupMessage?: (id: string) => Promise<boolean>;
		};
	}
}

const SidebarContext = createContext<{
	open: boolean;
	/** Inline preference independent of temporary suppression or the mobile drawer. */
	requestedOpen: boolean;
	toggle: () => void;
	overlay: boolean;
	openOverlay: () => void;
	close: () => void;
	initialOrganization?: SourceOrganization;
}>({
	overlay: false,
	openOverlay: () => {},
	close: () => {},
	open: false,
	requestedOpen: false,
	toggle: () => {},
});

/** UX-1 mobile gestures: left-edge swipe opens overlay sidebar even over
 *  code blocks, but not inside table scrollers; swipe-left closes it cleanly. */
export const EDGE_SWIPE_ZONE_PX = 28;

export function shouldStartEdgeSidebarSwipe(opts: {
	clientX: number;
	overlay: boolean;
	open: boolean;
	hasModalDialog: boolean;
}): boolean {
	return opts.overlay && !opts.open && !opts.hasModalDialog && opts.clientX >= 0 && opts.clientX <= EDGE_SWIPE_ZONE_PX;
}

export function shouldCommitSidebarSwipe(opts: {
	dx: number;
	dy: number;
	durationMs: number;
	direction: "open" | "close";
}): boolean {
	const signed = opts.direction === "open" ? opts.dx : -opts.dx;
	if (signed < 28) return false;
	if (Math.abs(opts.dy) > signed * 0.85) return false;
	const velocity = signed / Math.max(opts.durationMs, 1);
	return signed >= 56 || (velocity >= 0.35 && signed >= 28);
}

export function useSidebar() {
	return useContext(SidebarContext);
}

export function SidebarProvider({ children, initialOrganization }: { children: React.ReactNode; initialOrganization?: SourceOrganization }) {
	useEffect(() => {
		const bridge = window.lh?.chatgpt;
		if (!bridge) return;
		const off = bridge.onChange((notifyCatalogReaders) => {
			if (notifyCatalogReaders !== false) notifySettingsSaved("keys");
		});
		notifySettingsSaved("keys"); // cover changes missed before this root-lifetime subscription
		return off;
	}, []);
	// Start closed so server and client first-render agree (no hydration
	// mismatch); the stored value is applied after mount.
	const [open, setOpen] = useState(false);
	const [narrow, setNarrow] = useState(false);
	const [mounted, setMounted] = useState(false);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const pathname = usePathname();
	useEffect(() => { setDrawerOpen(false); }, [pathname]);
	useEffect(() => {
		if (narrow && !IS_ELECTRON && drawerOpen) {
			window.dispatchEvent(new Event("lh:sidebar-overlay-open"));
		}
	}, [narrow, drawerOpen]);

	useEffect(() => {
		// Electron shell detection (merged chrome, 2026-09-17): keys the
		// .lh-electron CSS (app/globals.css) that turns the header bands
		// into the window's drag surface. Post-mount only — server HTML
		// and first client render must agree (no hydration mismatch),
		// and in the plain browser the class never appears.
		if (IS_ELECTRON) {
			document.documentElement.classList.add("lh-electron");
			document.documentElement.dataset.lhPlatform = window.lh?.platform ?? "";
		}

		// THE ZOOM TRUTH (owner round 7, 2026-10-05): ⌘±/⌘0 zoom the UI
		// (Electron zoomFactor) while the native traffic lights stay
		// physical-fixed — the CSS gutter lengths divide by this factor so
		// their RENDERED size never moves. getZoom covers the first-paint
		// race; every later change arrives as an lh:zoom push.
		const setZoomVar = (factor: number) =>
			document.documentElement.style.setProperty("--lh-zoom", String(factor));
		const off = window.lh?.onZoom?.(setZoomVar);
		void window.lh?.getZoom?.().then(setZoomVar);

		const stored = localStorage.getItem(STORAGE_KEY);
		// Default: open (first run introduces the sidebar).
		setOpen(stored === null ? true : stored === "1");
		setMounted(true);
		return () => off?.();
	}, []);

	// Narrow-window auto-close/auto-restore (see SIDEBAR_AUTOCLOSE note):
	// fires only on actual resizes — a boolean compare, no layout work.
	// Both this and the mount effect land before the first paint, so a
	// narrow window never flashes the open sidebar on load.
	useEffect(() => {
		const onResize = () => setNarrow(isSidebarOverlayViewport(window, IS_ELECTRON));
		onResize();
		const coarse = window.matchMedia?.("(pointer: coarse)");
		coarse?.addEventListener("change", onResize);
		window.addEventListener("resize", onResize);
		window.addEventListener("orientationchange", onResize);
		return () => {
			coarse?.removeEventListener("change", onResize);
			window.removeEventListener("resize", onResize);
			window.removeEventListener("orientationchange", onResize);
		};
	}, []);

	const toggle = useCallback(() => {
		if (narrow && !IS_ELECTRON) { setDrawerOpen((value) => !value); return; }
		// Opening while narrow (auto-closed, or the user's own closed-at-
		// narrow): ask the shell to widen to the threshold — the resize
		// listener flips `narrow` and the sidebar appears. The preference
		// persists like any other open, so a restart at a narrow width
		// still auto-restores when widened.
		if (narrow && !open) {
			localStorage.setItem(STORAGE_KEY, "0");
			setOpen(true);
			window.lh?.expandWindow();
			return;
		}
		setOpen((v) => {
			localStorage.setItem(STORAGE_KEY, v ? "0" : "1");
			return !v;
		});
	}, [narrow, open]);

	// ⌘B: the global shortcut dispatches kbdEventForAction("toggle-sidebar")
	// and the context answers on exactly that name — the shared spelling
	// is the fix for the interlude bug (the listener sat on the pre-
	// convention name "lh:toggle-sidebar" while the dispatcher sent
	// "lh:kbd-toggle-sidebar", so ⌘B silently did nothing; owner
	// 2026-09-25).
	useEffect(() => {
		const event = kbdEventForAction("toggle-sidebar");
		const onToggle = () => toggle();
		window.addEventListener(event, onToggle);
		return () => window.removeEventListener(event, onToggle);
	}, [toggle]);

	return (
		<SidebarContext.Provider value={{
			open: narrow ? (!IS_ELECTRON && drawerOpen) : open, requestedOpen: open, toggle,
			overlay: narrow && !IS_ELECTRON, openOverlay: () => setDrawerOpen(true), close: () => setDrawerOpen(false), initialOrganization,
		}}>
			{/* transitions gated on mount: no slide-in flash on page load */}
			<div className={cn("lh-app-root flex h-[var(--vvh,var(--lh-app-height,100dvh))]", mounted && "[&_.sidebar-motion]:transition-[width,margin,opacity,transform,translate]")}>{children}</div>
		</SidebarContext.Provider>
	);
}

const sidebarToggleFootprint = (open: boolean) => cn("sidebar-motion h-9 shrink-0 duration-[55ms]",
	open ? "w-0 -mr-3" : "w-9 mr-0 lh-closed-toggle");

/** Reserve the toggle's animated width and native traffic-light gutter
 * in a separate paint layer without adding a second control or drag mask. */
export function SidebarToggleSpacer() {
	const { open } = useSidebar();
	return <span aria-hidden="true" className={sidebarToggleFootprint(open)} />;
}

/** Hamburger for page headers — only visible when the sidebar is closed.
 *
 *  Owner, round 6c: the toggle is ALWAYS MOUNTED, owning a slot whose
 *  width+margin animate in LOCKSTEP with the sidebar's own width
 *  transition (same duration-[55ms], same easing, both gated on mount) —
 *  before, it mounted/unmounted in one frame, so its 48px footprint
 *  (button + gap) popped and dragged the title and chips sideways while
 *  the sidebar was still mid-slide. When open the slot is exactly zero
 *  (w-0 -mr-3: width 0, the negative margin cancels the header's gap-3),
 *  so resting layouts are pixel-identical to the old conditional render.
 *  The icon fades with the slot and is clipped by it as it collapses —
 *  no popping in either direction. */
export function SidebarToggle() {
	const { open, toggle } = useSidebar();
	return (
		<span className={cn(sidebarToggleFootprint(open), "lh-no-drag relative flex overflow-hidden")}>
			<Hint label="Open sidebar" action="toggle-sidebar">
			<Button
				variant="ghost"
				size="icon"
				aria-label="Open sidebar"
				aria-hidden={open}
				tabIndex={open ? -1 : 0}
				onClick={toggle}
				className={cn("sidebar-motion duration-[55ms]", open ? "pointer-events-none opacity-0" : "opacity-100")}
			>
				{/* Owner, round 6: size-4, SAME as the close glyph — the toggle
				    must not grow when the sidebar is closed (it did: size-5 here).
				    The small look is the standard, both directions. */}
				<PanelLeftOpenIcon className="size-4" />
			</Button>
			</Hint>
		</span>
	);
}

/**
 * The row's status indicator (owner, minimal-color round): the braille
 * spinner, ONLY while a teach turn is in flight — monochrome motion, the
 * terminal's own glyph, existing exactly as long as the work does and
 * vanishing the moment it ends. Every other state renders NOTHING:
 * phases only advance (all sessions end in Teaching — phase-as-signal was
 * decoration, now retired app-wide), and question-pending is the dominant
 * RESTING state of real sessions — a resting state has no scan value, so
 * the meta line's "Waiting for input" text carries it. Idle is the
 * absence of a signal, by design.
 */
function SessionStatus({ busy }: { busy: boolean }) {
	if (!busy) return null;
	return <BrailleSpinner />;
}

/** Compact "how long ago": "just now", "5m ago", "3h ago", "2d ago",
 *  then a plain date. How long a session has been WAITING matters more
 *  than an absolute timestamp. Beyond a week the date renders ISO
 *  (YYYY-MM-DD, zero-padded) — the international standard: unambiguous
 *  in any locale and it sorts (owner, typography round 5; the old
 *  M/D/YYYY was the US convention. A user-locale setting can come later
 *  — trivial, a format function swap). Pure — exported for tests. */
export function timeAgo(iso: string, now = new Date()): string {
	const ms = now.getTime() - new Date(iso).getTime();
	if (ms < 60_000) return "just now";
	const min = Math.floor(ms / 60_000);
	if (min < 60) return `${min}m ago`;
	const h = Math.floor(min / 60);
	if (h < 24) return `${h}h ago`;
	const d = Math.floor(h / 24);
	if (d < 7) return `${d}d ago`;
	const date = new Date(iso);
	const mm = String(date.getMonth() + 1).padStart(2, "0");
	const dd = String(date.getDate()).padStart(2, "0");
	return `${date.getFullYear()}-${mm}-${dd}`;
}

/** The row's second line: the state when a state exists (waiting/working),
 *  otherwise just how long ago. The message count is DROPPED (owner,
 *  typography round 5): it informed no decision — clutter. messageCount
 *  still rides the API payload, so this is a one-line flip back if it's
 *  ever wanted. */
function sessionMeta(chat: ChatListItem, kind?: CatalogSessionKind): string {
	if (chat.compacting) return `Compacting context · ${timeAgo(chat.updatedAt)}`;
	if (chat.pendingQuestion) return `Waiting for input · ${timeAgo(chat.updatedAt)}`;
	// Practice-shaped: native practice, or a plugin kind declaring the shape.
	if (((chat.kind ?? "teach") === "practice" || kind?.shape === "practice") && chat.pendingProblem) {
		return `Problem waiting · ${timeAgo(chat.updatedAt)}`;
	}
	if (chat.busy) return "Working…";
	return timeAgo(chat.updatedAt);
}

/**
 * One session row: the status spinner (only while working), then title +
 * state-aware meta. Exported for render tests — pure function of the
 * list item.
 */
export function SessionRow({
	chat,
	active,
	onOpen,
	onPrefetch,
	kbdSelected = false,
	onContextMenu,
	depth = 0,
	compact = false,
	kind,
}: {
	chat: ChatListItem;
	compact?: boolean;
	/** The row's plugin session kind from the live catalog (stage C, C3):
	 *  its icon rides the far right like practice's dumbbell; a kind whose
	 *  plugin is inactive shows the puzzle fallback. */
	kind?: CatalogSessionKind;
	active: boolean;
	onOpen: () => void;
	onPrefetch?: () => void;
	/** Folder depth in the sidebar tree (0 = unfiled). */
	depth?: number;
	/** Keyboard-cycle highlight (shortcut wave A: Alt+↑/↓ + Alt+Enter) —
	 *  visually distinct from the active session, which stays filled. */
	kbdSelected?: boolean;
	/** Right-click opens the context menu (wave 6: Rename / Delete). */
	onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
	const rowButton = (
		<button
			type="button"
			onClick={onOpen}
			onPointerDown={onPrefetch}
			onMouseEnter={onPrefetch}
			onContextMenu={onContextMenu}
			data-testid={kbdSelected ? "session-row-kbd" : "session-row"}
			data-session-id={chat.id}
			aria-current={active ? "page" : undefined}
			className={cn(
				"relative flex w-full items-center gap-2 rounded-md text-left hover:bg-row-hover active:bg-row-pressed",
				onContextMenu ? "pr-10 md:pr-3" : "pr-3",
				compact ? SIDEBAR_COMPACT_ROW : "py-2 max-md:min-h-11 max-md:py-2.5",
				active && "bg-row-selected",
				kbdSelected && !active && "bg-row-selected ring-1 ring-inset ring-ring",
			)}
			style={{ paddingLeft: sidebarRowBox(depth).paddingLeft }}
		>
			<SessionStatus busy={chat.busy || chat.compacting} />
			<span className="min-w-0 flex-1">
				<span className={cn("block truncate", compact ? sidebarNameFont(true) : "font-ui text-sm font-semibold")}>{chat.title}</span>
				{!compact && <span className="block text-xs text-muted-foreground">{sessionMeta(chat, kind)}</span>}
			</span>
			{/* The dumbbell rides the FAR RIGHT (owner round 6, 2026-10-05) —
			    was left of the name; right-aligned keeps the titles flush with
			    the teaching rows and reads cleaner. */}
			{(chat.kind ?? "teach") === "practice" && (
				<DumbbellIcon className="size-3.5 shrink-0 text-muted-foreground/70" aria-label="Practice session" />
			)}
			{isPluginSessionKindId(chat.kind) && (
				<SessionKindIcon
					icon={kind?.icon}
					label={kind ? `${kind.label} session` : "Plugin session (plugin unavailable)"}
					className="size-3.5 text-muted-foreground/70"
				/>
			)}
		</button>
	);
	if (!onContextMenu) return rowButton;
	return (
		<div className="group/row relative flex w-full items-center">
			{rowButton}
			<button
				type="button"
				data-testid={`session-actions-${chat.id}`}
				aria-label={`Session actions for ${chat.title}`}
				onClick={(e) => {
					e.stopPropagation();
					onContextMenu(e);
				}}
				className="absolute right-1 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-row-hover hover:text-foreground focus-visible:opacity-100 md:size-6 md:can-hover:opacity-0 md:group-hover/row:opacity-100 md:group-focus-within/row:opacity-100"
			>
				<MoreHorizontalIcon aria-hidden="true" className="size-4" />
			</button>
		</div>
	);
}

/** The inline-rename row (wave 6): same geometry as SessionRow, but the
 *  title line becomes a text input — select-all on entry (the click means
 *  "replace", the header rename's rule), Enter/blur commits, Esc discards.
 *  The row retains the list's density mid-edit. */
export function RenameRow({ chat, kind, onCommit, onCancel, depth = 0, compact = false }: {
	chat: ChatListItem;
	kind?: CatalogSessionKind;
	onCommit: (next: string) => void;
	onCancel: () => void;
	depth?: number;
	compact?: boolean;
}) {
	const [draft, setDraft] = useState(chat.title);
	const interactions = useOptionalInteractionLayers();
	const inputRef = useRef<HTMLInputElement | null>(null);
	useEffect(() => {
		const el = inputRef.current;
		if (el) {
			el.focus();
			el.select();
		}
	}, []);
	return (
		<div
			data-testid="session-rename-row"
			className={cn("relative flex w-full items-center bg-row-selected pr-3", compact ? SIDEBAR_COMPACT_ROW : "py-2")}
			style={{ paddingLeft: sidebarRowBox(depth).paddingLeft }}
		>
			{/* NOTHING MOVES (owner, polish round): an idle row renders no
			    status spacer (SessionStatus is null when not busy), so the
			    title starts at the row's own px-3 — 12px in. The old rename
			    row always carried a 14px spacer + gap + the input's border
			    and padding, landing the text ~41px in (and the meta with
			    it). The input here is borderless and padding-free at the
			    exact title x; the underline is the only editing cue. */}
			<span className="flex min-w-0 w-full flex-col">
				<input
					ref={inputRef}
					value={draft}
					spellCheck={false}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={() => onCommit(draft)}
					onKeyDown={(e) => {
						if (e.key === "Enter") e.currentTarget.blur();
						if (e.key === "Escape") {
							if (interactions && !interactions.isElementEligible(e.currentTarget)) return;
							interactions?.claimEscape(e);
							e.stopPropagation(); // discard, not also the sidebar/chat chains
							onCancel();
						}
					}}
					aria-label="Rename session"
					data-testid="session-rename-input"
					className={cn("w-full min-w-0 truncate border-0 border-b border-border bg-transparent px-0 text-foreground outline-none", compact ? sidebarNameFont(true) : "font-ui font-semibold", "text-base md:text-sm")}
				/>
				{!compact && <span className="block truncate text-xs text-muted-foreground">{sessionMeta(chat, kind)}</span>}
			</span>
		</div>
	);
}

/** Coalesce window (ms) so a local `lh:turn-state` settle refresh and the
 *  adjacent `turn-settled` SSE event trigger only one `GET /api/chats`. */
export const SIDEBAR_SETTLE_COALESCE_MS = 1500;

/** Pure helper: skip redundant `GET /api/chats` on `turn-started` when the
 *  local optimistic `lh:turn-state` already marked this chat busy. */
export function shouldSkipTurnStartedRefresh(
	chats: readonly { id: string; busy?: boolean }[] | null | undefined,
	chatId: string,
): boolean {
	return chats?.some((c) => c.id === chatId && c.busy === true) === true;
}

/** Pure helper: skip duplicate `GET /api/chats` on `turn-settled` when a local
 *  settle refresh for the same chat already fired within the coalesce window. */
export function shouldSkipTurnSettledRefresh(
	lastSettled: { chatId: string; at: number } | null | undefined,
	chatId: string,
	nowMs: number,
): boolean {
	return Boolean(lastSettled && lastSettled.chatId === chatId && nowMs - lastSettled.at < SIDEBAR_SETTLE_COALESCE_MS);
}

/** The kind filter (practice sessions, owner 2026-10-04): Teaching /
 *  Practice / one segment per active plugin session kind (stage C, owner
 *  C3) / All — a client-side filter over the same snapshot, persisted in
 *  localStorage, defaulting to All. */
export type SessionKindFilter = SessionFilter;
const KIND_FILTER_KEY = "lh:session-kind-filter";
const SESSION_DOOR_CLASS = "flex min-w-0 w-full items-center gap-1.5 rounded-md px-2 py-1.5 max-md:min-h-11 max-md:justify-center max-md:rounded-xl max-md:border max-md:border-control-edge max-md:bg-control max-md:px-3 max-md:text-sm max-md:normal-case max-md:tracking-normal max-md:text-foreground text-sm text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground active:bg-row-pressed";

function setChats(value: ChatListItem[] | ((previous: ChatListItem[] | null) => ChatListItem[] | null)) {
	const previous = getSwrData<ChatListItem[]>(SWR_KEYS.chats) ?? null;
	const next = typeof value === "function" ? value(previous) : value;
	if (next && next !== previous) setSwrData(SWR_KEYS.chats, next);
}

/** Pure guard: never flash a flat unfoldered session list while the initial
 *  folder hierarchy is still loading. Once an organization is known (SSR seed,
 *  SWR cache, or live fetch) — or the initial read settles on failure — render
 *  the session tree immediately. */
export function canRenderSessionTree(opts: {
	chats: readonly ChatListItem[] | null | undefined;
	organization: SourceOrganization | undefined;
	foldersSettled: boolean;
}): boolean {
	if (!opts.chats) return false;
	return Boolean(opts.organization) || opts.foldersSettled;
}

// Preview/reveal commits belong to the content column, not the sidebar tree.
const SessionsSidebar = memo(function SessionsSidebar({ onOpenSession }: { onOpenSession: (chat: ChatListItem) => void }) {
	const { appearance: { compactSessionList } } = useAppearance();
	const interactions = useInteractionLayers();
	const { open, toggle, overlay, close, initialOrganization } = useSidebar();
	const chats = useCachedChatList() ?? null;
	const [query, setQuery] = useState("");
	const [storedFilter, setKindFilter] = useState<SessionKindFilter>("all");
	const catalog = useKindCatalog();
	const filters = useMemo(() => sessionFilters(catalog), [catalog]);
	// A stored plugin-kind filter whose plugin went inactive reads as All
	// (its segment is gone) without forgetting the choice for re-enable.
	const kindFilter: SessionKindFilter = filters.includes(storedFilter) ? storedFilter : "all";
	useEffect(() => {
		const stored = window.localStorage.getItem(KIND_FILTER_KEY);
		if (stored === "teach" || stored === "all" || stored === "practice" || isPluginSessionKindId(stored ?? undefined)) setKindFilter(stored as SessionKindFilter);
	}, []);
	const setFilter = useCallback((f: SessionKindFilter) => {
		setKindFilter(f);
		window.localStorage.setItem(KIND_FILTER_KEY, f);
	}, []);
	const pathname = usePathname();
	const router = useRouter();
	const { open: openSettings } = useSettingsDialog();

	/* New session (owner, 2026-09-13): NO POST — the button opens the
	   sessionless draft view; the session is created only when the first
	   message is sent (and that message becomes its title). Search: a
	   client-side filter over the poll snapshot — no server round trip. */
	const newSession = useCallback(() => {
		router.push("/chat/new");
	}, [router]);

	/* FUZZY (owner round 8, 2026-10-05): subsequence match ranked by
	 * fuzzyScore — prefix beats word-boundary beats scattered. FOLDERS
	 * (approved plan): the list is the shared source organization's tree;
	 * the type filter still narrows sessions first, search keeps matching
	 * titles only, and each tree level ranks by match while searching.
	 * Outside search every level orders by recent activity. Any active
	 * filter or search hides folders without matches. */
	const { directory, settled: foldersSettled, failure: folderFailure, clearFailure: clearFolderFailure, reportFailure: reportFolderFailure, change: changeFolders } = useSourceDirectory(open);
	const organization = directory?.organization ?? initialOrganization;
	const { openFolders, setOpen: setFolderOpen } = useOpenFolders();
	const searching = query.trim() !== "";
	// Search shows every folder open; collapsing one there affects only that
	// search, never the remembered open/closed state.
	const [searchFolds, setSearchFolds] = useState<{ query: string; ids: ReadonlySet<string> }>({ query: "", ids: new Set() });
	const searchFolded = useCallback((id: string) => searchFolds.query === query && searchFolds.ids.has(id), [searchFolds, query]);
	const isFolderOpen = useCallback((id: string) => searching ? !searchFolded(id) : openFolders.has(id), [searching, searchFolded, openFolders]);
	const toggleFolder = useCallback((id: string) => {
		if (searching) {
			setSearchFolds((previous) => {
				const ids = new Set(previous.query === query ? previous.ids : []);
				if (ids.has(id)) ids.delete(id); else ids.add(id);
				return { query, ids };
			});
			return;
		}
		setFolderOpen(id, !openFolders.has(id));
	}, [searching, query, openFolders, setFolderOpen]);
	const tree = useMemo(() => {
		if (!canRenderSessionTree({ chats, organization, foldersSettled })) return null;
		const include = kindFilter === "all" ? undefined : (c: ChatListItem) => matchesSessionFilter(c.kind, kindFilter);
		return buildSessionTree(chats!, organization, { query, include });
	}, [chats, foldersSettled, kindFilter, organization, query]);
	const rows = useMemo(() => tree && flattenSessionTree(tree, isFolderOpen), [tree, isFolderOpen]);
	// The keyboard walk follows the visible session rows in tree order.
	const shown = useMemo(() => rows?.flatMap((r) => r.type === "session" ? [r.session] : []) ?? null, [rows]);

	const refreshInFlightRef = useRef(false);
	const compactionRevision = useRef(0);
	const refresh = useCallback(async () => {
		// In-flight coalesce (S6): event bursts may land several refresh
		// calls at once — one fetch serves them all; anything newer arrives
		// with the next event's fetch.
		if (refreshInFlightRef.current) return;
		refreshInFlightRef.current = true;
		const revision = compactionRevision.current;
		try {
			const res = await fetch("/api/chats", { cache: "no-store" });
			const d = (await res.json()) as { chats: ChatListItem[] };
			// The compaction event schedules a fresh list read. Do not let an
			// older snapshot bring its finished spinner back.
			if (revision === compactionRevision.current) setChats(d.chats);
		} catch {
			// a transient failure keeps the last snapshot
			setChats((prev) => prev ?? []);
		} finally {
			refreshInFlightRef.current = false;
			// The debounced refresh may itself have coalesced with this read.
			if (revision !== compactionRevision.current) void refreshRef.current();
		}
	}, []);

	// Lightweight prefetch (UX-3): warm /chat/new and top 4 visible recent
	// sessions (route chunk + tail JSON) when sidebar opens or on pointerDown,
	// respecting Data Saver and deduplicating per route/session.
	const prefetchedRoutesRef = useRef(new Set<string>());
	const prefetchChat = useCallback((chat: Pick<ChatListItem, "id" | "title" | "kind">) => {
		if (!canSpeculativelyPrefetch()) return;
		// Dynamic session routes share the current chunk. Prefetching just
		// loading.tsx can trigger an additional Suspense fallback on click.
		prefetchChatTail(chat.id, chat);
	}, []);

	useEffect(() => {
		if (!open || !canSpeculativelyPrefetch()) return;
		if (!prefetchedRoutesRef.current.has("/chat/new")) {
			prefetchedRoutesRef.current.add("/chat/new");
			try { router.prefetch("/chat/new"); } catch {}
		}
		const targets = (shown ?? []).slice(0, 4);
		if (targets.length === 0) return;
		const timer = setTimeout(() => {
			for (const chat of targets) {
				if (pathname === `/chat/${chat.id}`) continue;
				prefetchChat(chat);
			}
		}, 120);
		return () => clearTimeout(timer);
	}, [open, shown, pathname, router, prefetchChat]);

	/* Instant rename propagation (2026-09-17): the chat header's rename
	   commits dispatch lh:chat-renamed; patch the snapshot in place instead
	   of waiting for the 2.5s poll. */
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id: string; title: string }>).detail;
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, title } : c)) : prev));
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		return () => window.removeEventListener("lh:chat-renamed", onRenamed);
	}, []);

	/* INSTANT TURN-STATE (owner, sidebar round 2026-10-02): the open
	   session broadcasts lh:turn-state the instant its turn starts
	   (submitted — the optimistic machine's own flip) and at settle —
	   busy mirrors the server's own definition (isTurnRunning), so the
	   patch is exact: spinner up the moment the action happens, cleared
	   and refetched once at settle (title/order move with turns). The
	   events channel is the backstop for everything only the server
	   knows: other windows, wake turns in unopened sessions. A start on
	   a chat not yet in the snapshot (a brand-new session) = one
	   immediate refresh instead of a patch. */
	const chatsRef = useRef(chats);
	chatsRef.current = chats;
	const eventDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const lastSettledRefreshRef = useRef<{ chatId: string; at: number } | null>(null);
	useEffect(() => {
		const onTurnState = (e: Event) => {
			const { id, running } = (e as CustomEvent<{ id: string; running: boolean }>).detail;
			if (running) {
				if (chatsRef.current?.some((c) => c.id === id)) {
					setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, busy: true } : c)) : prev));
				} else {
					void refresh(); // the brand-new session: it isn't in the snapshot yet
				}
				return;
			}
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, busy: false } : c)) : prev));
			if (eventDebounceRef.current) {
				clearTimeout(eventDebounceRef.current);
				eventDebounceRef.current = undefined;
			}
			lastSettledRefreshRef.current = { chatId: id, at: Date.now() };
			void refresh(); // settle: the server snapshot is now truthful — land it now
		};
		window.addEventListener("lh:turn-state", onTurnState);
		return () => window.removeEventListener("lh:turn-state", onTurnState);
	}, [refresh]);

	/* PUSH (architecture S6, 2026-10-02): the 2.5s poll is RETIRED — the
	   last standing network poll in the app. List truth arrives as
	   events: chats-changed (create/rename/delete — the list-SHAPE
	   writes), and turn-started/turn-settled for EVERY chat (unfiltered:
	   any chat's turn flips busy/order/phase in this list). Announced
	   fetches ride the 250ms trailing debounce (the S4/S5 law); resync
	   (reconnect / dev-restart) is immediate. lh:turn-state +
	   lh:chat-renamed stay for same-tab INSTANTS — local beats any
	   round-trip. */
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const scheduleEventRefresh = () => {
		if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		eventDebounceRef.current = setTimeout(() => {
			eventDebounceRef.current = undefined;
			void refreshRef.current();
		}, 250);
	};
	useServerEvent("chats-changed", scheduleEventRefresh);
	useServerEvent("turn-started", (p) => {
		if (!shouldSkipTurnStartedRefresh(chatsRef.current, p.chatId)) {
			scheduleEventRefresh();
		}
	});
	useServerEvent("turn-settled", (p) => {
		if (!shouldSkipTurnSettledRefresh(lastSettledRefreshRef.current, p.chatId, Date.now())) {
			scheduleEventRefresh();
		}
	});
	useServerEvent("compaction-changed", ({ chatId, running }) => {
		compactionRevision.current++;
		setChats(prev => prev?.map(c => c.id === chatId ? { ...c, compacting: running } : c) ?? null);
		scheduleEventRefresh();
	});
	useServerResync(() => void refreshRef.current());
	useEffect(
		() => () => {
			if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		},
		[],
	);

	/* ── Keyboard seams (shortcut wave A, 2026-09-17; search-walk round
	   2026-10-10) ── ⌘⇧F focuses the search field — and THE SEARCH OWNS THE
	   WALK: ↑/↓ cycle the filtered list (wrap — "cycle"), Enter opens the
	   walked row, or the FIRST match when nothing is walked (owner,
	   2026-10-10 — the quick-open pattern: ⌘⇧F, type, Enter, done). The
	   Alt+↑/↓/↵ global cycle was RETIRED the same round: barely used,
	   felt laggy. The selection is a row index into `shown`, so the walk
	   follows whatever the query + kind filter leave. Mouse and keyboard
	   coexist: hovering doesn't claim, a click or an open clears the
	   selection. */
	const [kbdIndex, setKbdIndex] = useState<number | null>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);

	/* ── Wave 6 chunk A: context menu + inline rename + deletion ──
	   Right-click a session row → MenuShell: the two management actions
	   first (owner ruling), then — below a hairline — the extraction
	   coverage block (owner-locked redesign 2026-09-24, order refined
	   2026-09-24: Rename/Delete on top, the numbers + manual Extract
	   affordance at the bottom). The anchor is the row that was
	   right-clicked — assigned into a ref before the state flip so the
	   shell measures it on its first (hidden) pass. */
	const [ctxChatId, setCtxChatId] = useState<string | null>(null);
	const ctxAnchorRef = useRef<HTMLElement | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<ChatListItem | null>(null);

	const openContext = (e: React.MouseEvent<HTMLButtonElement>, chat: ChatListItem) => {
		e.preventDefault(); // suppress the native menu
		ctxAnchorRef.current = e.currentTarget;
		setCtxFolderId(null);
		setCtxChatId(chat.id);
	};

	// The menu contract (agent-section's): any pointerdown outside the menu
	// or its row closes it; Esc is CLAIMED so it never also aborts a turn
	// or folds the sidebar. Right-clicking another row re-anchors: its
	// pointerdown closes this menu, its contextmenu opens the next.
	useEffect(() => {
		if (ctxChatId === null) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="session-context-menu"]'))) return;
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (ctxAnchorRef.current?.contains(target)) return;
			setCtxChatId(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [ctxChatId, interactions]);

	// Inline rename (owner ruling, wave 6): the row swaps to a text input;
	// commit rides the SAME plumbing as the header rename — PUT the title,
	// then lh:chat-renamed patches every listener (this sidebar's own
	// listener patches the snapshot instantly; an open chat header hears
	// it too). Esc discards; empty commit discards (the header's rules).
	const commitRename = useCallback(async (id: string, next: string) => {
		setRenamingId(null);
		const t = next.trim();
		if (t === "") return;
		try {
			const res = await fetch(`/api/chats/${id}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: t }),
			});
			if (!res.ok) throw new Error(`rename failed: ${res.status}`);
			window.dispatchEvent(new CustomEvent("lh:chat-renamed", { detail: { id, title: t } }));
		} catch (err) {
			console.error("rename failed:", err); // keep the old title
		}
	}, []);

	// Delete success: patch the list instantly (the poll is the backstop),
	// navigate home if the open session died (the chat view unmounts —
	// drafts die with it, no orphan bubbles), and announce the graph
	// revision so the graph view refetches (deletion is the one writer
	// the status poll can't see — no run ever transitions some→none).
	const onDeleted = useCallback(
		(id: string, _mode: ChatDeleteMode, graphRevision: number) => {
			clearOpeningPrompt(id);
			setDeleting(null);
			setChats((prev) => (prev ? prev.filter((c) => c.id !== id) : prev));
			if (pathname === `/chat/${id}`) router.push("/");
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { revision: graphRevision } }));
		},
		[pathname, router],
	);

	useEffect(() => {
		const onFocusSearch = () => {
			if (interactions.getActiveModal() || interactions.getTopLayer()?.kind === "popup") return;
			if (!open) toggle();
			// A clipped (overflow-hidden) input still focuses — the sidebar's
			// slide-in doesn't gate the keystroke.
			requestAnimationFrame(() => { if (isInteractionScopeEligible(searchRef.current, interactions)) searchRef.current?.focus(); });
		};
		window.addEventListener("lh:kbd-sessions-search", onFocusSearch);
		return () => window.removeEventListener("lh:kbd-sessions-search", onFocusSearch);
	}, [open, toggle, interactions]);

	// Keep the kbd-selected row in view.
	const kbdId = kbdIndex === null ? null : shown?.[kbdIndex]?.id ?? null;
	useEffect(() => {
		if (kbdId === null) return;
		listRef.current?.querySelector(`[data-session-id="${CSS.escape(kbdId)}"]`)?.scrollIntoView({ block: "nearest" });
	}, [kbdId]);

	// Remember and restore the sidebar session-list scroll position across reloads.
	const restoredScrollRef = useRef(false);
	const queryTrimmed = query.trim();
	const queryRef = useRef(queryTrimmed);
	queryRef.current = queryTrimmed;
	useEffect(() => {
		const el = listRef.current;
		if (!el) return;
		let raf = 0;
		const saveNow = () => {
			if (queryRef.current) return;
			writeSidebarScrollTop(el.scrollTop);
		};
		const onScroll = () => {
			if (queryRef.current) return;
			if (raf) return;
			raf = window.requestAnimationFrame(() => {
				raf = 0;
				saveNow();
			});
		};
		el.addEventListener("scroll", onScroll, { passive: true });
		window.addEventListener("pagehide", saveNow);
		return () => {
			if (raf) window.cancelAnimationFrame(raf);
			el.removeEventListener("scroll", onScroll);
			window.removeEventListener("pagehide", saveNow);
			saveNow();
		};
	}, []);
	useEffect(() => {
		if (restoredScrollRef.current || rows === null || queryTrimmed) return;
		const el = listRef.current;
		if (!el) return;
		const saved = readSidebarScrollTop();
		if (saved === null || saved === 0) {
			restoredScrollRef.current = true;
			return;
		}
		if (el.scrollHeight <= el.clientHeight && rows.length > 0) return;
		restoredScrollRef.current = true;
		el.scrollTop = clampScrollTop(saved, el.scrollHeight, el.clientHeight);
	}, [rows, open, queryTrimmed, kindFilter]);

	useEffect(() => {
		if (!open) return;
		void refresh();
		// Opening + navigation refetch; while open, the events channel owns
		// freshness (S6) — no interval, nothing standing.
	}, [open, pathname, refresh]);

	/* ── Folders (approved plan): drag to move, right-click a folder for
	   Rename / New subfolder / Delete. ── */
	const folderDrop = useSidebarDrop(organization, changeFolders);
	const [creatingFolder, setCreatingFolder] = useState<{ parentId: string | null } | null>(null);
	const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
	const [ctxFolderId, setCtxFolderId] = useState<string | null>(null);
	const [deletingFolder, setDeletingFolder] = useState<{ id: string; name: string; copy: DeleteDialogCopy; scope: FolderDeletionScope } | null>(null);
	const folderAnchorRef = useRef<HTMLElement | null>(null);
	const openFolderContext = (e: React.MouseEvent<HTMLButtonElement>, id: string) => {
		e.preventDefault();
		folderAnchorRef.current = e.currentTarget;
		setCtxChatId(null);
		setCtxFolderId(id);
	};
	useEffect(() => {
		if (ctxFolderId === null) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="folder-context-menu"]'))) return;
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (folderAnchorRef.current?.contains(target)) return;
			setCtxFolderId(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [ctxFolderId, interactions]);
	// A folder deletion's success: the session Delete's, for every session
	// that went (list patch, home if the open one died, graph refetch).
	const onFolderDeleted = useCallback(({ deletedChatIds, graphRevision }: { deletedChatIds: string[]; graphRevision: number }) => {
		setDeletingFolder(null);
		const gone = new Set(deletedChatIds);
		for (const id of gone) clearOpeningPrompt(id);
		setChats((prev) => (prev ? prev.filter((c) => !gone.has(c.id)) : prev));
		const openId = pathname.startsWith("/chat/") ? pathname.slice("/chat/".length) : null;
		if (openId !== null && gone.has(openId)) router.push("/");
		window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { revision: graphRevision } }));
	}, [pathname, router]);
	// The folder Delete (owner, 2026-11-18): the folder, its subfolders and
	// every session inside go — practice sessions hidden by the type filter
	// included — after the session dialog's confirmation; imported notes
	// inside move to the parent. A folder without sessions goes at once.
	const deleteFolder = (id: string) => {
		if (!directory) return;
		const organization = directory.organization;
		const folder = organization.folders.find((f) => f.id === id);
		const scope = folderDeletionScope(directory, id);
		if (!folder || !scope) return;
		setCtxFolderId(null);
		clearFolderFailure();
		if (scope.chatIds.length === 0) {
			void fetch(`/api/graph/sources/folders/${encodeURIComponent(id)}?mode=preserve`, {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(scope),
			})
				.then(async (res) => { if (!res.ok) reportFolderFailure(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Could not delete the folder (${res.status}).`); })
				.catch(() => reportFolderFailure("Could not delete the folder — network error."));
			return;
		}
		const affectedIds = new Set(scope.chatIds);
		const affected = directory.sources.filter(source => affectedIds.has(source.id));
		const sessions = affected.map(source => ({ id: source.id, title: source.label || source.id }));
		const input = {
			sessions: scope.chatIds.length,
			noRecord: affected.filter(source => source.hasRecord === false).length,
			subfolders: scope.folderIds.length - 1,
			notes: scope.noteIds.length,
			parentName: folder.parentId === null ? null : organization.folders.find((f) => f.id === folder.parentId)?.name ?? null,
		};
		const copy = folderDeleteCopy(input);
		setDeletingFolder({ id, name: folder.name, copy: { ...copy, sessions }, scope });
	};

	const renderTree = (nodes: SessionTreeNode<ChatListItem>[], depth: number): React.ReactNode => nodes.map((node, index) => {
		if (node.type === "session") {
			const c = node.session;
			const active = pathname === `/chat/${c.id}`;
			const kind = sessionKindOf(catalog, c.kind);
			const placedIn = organization ? placementOf(organization, c.id)?.folderId ?? null : null;
			return (
				<SourceDragRow key={c.id} kind="source" id={c.id} name={c.title} enabled={Boolean(organization) && renamingId !== c.id}
					className="relative" style={{ marginLeft: sidebarRowBox(depth).marginLeft }} {...folderDrop.dropProps(placedIn)}>
					{renamingId === c.id ? (
						<RenameRow
							chat={c}
							kind={kind}
							depth={depth}
							compact={compactSessionList}
							onCommit={(next) => void commitRename(c.id, next)}
							onCancel={() => setRenamingId(null)}
						/>
					) : (
						<SessionRow
							chat={c}
							depth={depth}
							compact={compactSessionList}
							kind={kind}
							active={active}
							kbdSelected={kbdId === c.id}
							onPrefetch={active ? undefined : () => prefetchChat(c)}
							onOpen={() => {
								setKbdIndex(null);
								if (overlay) close();
								onOpenSession(c);
							}}
							onContextMenu={(e) => openContext(e, c)}
						/>
					)}
				</SourceDragRow>
			);
		}
		const folder = node.folder;
		const folderOpen = isFolderOpen(folder.id);
		const creatingHere = creatingFolder?.parentId === folder.id;
		const contentsShown = folderOpen && (node.children.length > 0 || creatingHere);
		return (
			<div key={folder.id} data-testid={`sidebar-folder-branch-${folder.id}`} className="relative" {...folderDrop.dropProps(folder.id)}>
				{/* Adjacent folders share one rule. Expanded folders use the
				    same outer rules, with no line under the folder heading. */}
				{nodes[index - 1]?.type !== "folder" && <SidebarFolderRule depth={depth} edge="top" />}
				{/* Keep the guide joined to the bottom rule below the last item. */}
				{contentsShown && (
					<div aria-hidden="true" data-testid={`sidebar-folder-thread-${folder.id}`} className="pointer-events-none absolute top-[23px] bottom-0 w-px bg-border/50"
						style={{ left: sidebarRail(depth) }} />
				)}
				<SidebarFolderRow
					folder={folder}
					depth={depth}
					open={folderOpen}
					compact={compactSessionList}
					draggable={Boolean(organization)}
					dropActive={folderDrop.dropTarget === folder.id}
					renaming={renamingFolderId === folder.id}
					onToggle={() => toggleFolder(folder.id)}
					onContextMenu={(e) => openFolderContext(e, folder.id)}
					onRename={(name) => changeFolders({ action: "rename-folder", id: folder.id, name })}
					onRenameDone={() => setRenamingFolderId(null)}
				/>
				{folderOpen && creatingHere && (
					<NewFolderRow depth={depth + 1} compact={compactSessionList} onDone={() => setCreatingFolder(null)}
						onCreate={(name) => changeFolders({ action: "create-folder", name, parentId: folder.id })} />
				)}
				{folderOpen && renderTree(node.children, depth + 1)}
				<SidebarFolderRule depth={depth} edge="bottom" />
			</div>
		);
	});

	return (
		<aside
			data-lh-panel="sidebar"
			data-session-sidebar=""
			role={overlay && open ? "dialog" : undefined}
			aria-modal={overlay && open ? true : undefined}
			aria-label="Session navigation"
			inert={!open}
			onClickCapture={(event) => {
				if (overlay && event.target instanceof Element && event.target.closest("a[href], [data-new-session-door]")) close();
			}}
			className={cn(
				"sidebar-motion shrink-0 overflow-hidden duration-[55ms]",
				overlay
					? cn(
						"fixed inset-0 z-40 w-full",
						"motion-reduce:duration-0",
						open ? "translate-x-0 pointer-events-auto" : "-translate-x-full pointer-events-none",
					)
					: cn("relative", open ? "w-64" : "w-0"),
			)}
			aria-hidden={!open}
		>
			<div className={cn("lh-session-sidebar flex h-full flex-col bg-sidebar", overlay ? "w-full" : "w-64 border-r")}>
				{/* LH wordmark — the owner's header; close toggle sits at the edge.
				    Merged chrome (2026-09-17): in Electron this band is the
				    window's drag surface and starts after the traffic lights
				    (.lh-lights-gutter); in the browser those classes are inert. */}
				<div className="lh-drag lh-lights-gutter flex items-center justify-between px-4 py-3 max-md:min-h-[54px] max-md:py-2">
					{/* The owner's mark (2026-09-17) replaces the "LH" text — still the
					    home link, still vertically centered by the band's items-center.
					    The 92px .lh-lights-gutter keeps it clear of the traffic lights
					    with the lights' own edge-inset as the gap. */}
					{/* Hover mirrors the ghost toggle buttons (owner ask, 2026-09-17):
					    same size-9 chip geometry, same hover:bg-row-hover treatment. */}
					<Hint
						// Kept (owner, subtlety round 2026-09-25) but to the RIGHT
						// of the logo, carrying its real shortcut: ⌘G jumps to
						// the graph view (keyboard-shortcuts routes it to "/",
						// the same destination as this logo).
						label="Home"
						action="jump-graph"
						side="right"
					>
						<Link
							href="/"
							aria-label="Home"
							className="lh-no-drag flex size-9 max-md:size-10 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-row-hover hover:text-accent-foreground"
						>
							<LhMark className="size-6" />
						</Link>
					</Hint>
					<Hint label="Close sidebar" action="toggle-sidebar">
						<Button
							variant="ghost"
							size="icon"
							aria-label="Close sidebar"
							onClick={toggle}
							className={cn("lh-no-drag", overlay && "size-10 rounded-full border border-control-edge bg-control")}
						>
							{overlay ? <XIcon className="size-4" /> : <PanelLeftCloseIcon className="size-4" />}
						</Button>
					</Hint>
				</div>

				{/* Core doors always lead explicit plugin sidebar placements. */}
				<PluginSidebarActions>
					<button
						type="button"
						data-new-session-door=""
						data-testid="new-session"
						title="Teaching"
						onClick={() => void newSession()}
						className={SESSION_DOOR_CLASS}
					>
						<PlusIcon className="size-4 shrink-0" />
						<span className="min-w-0 truncate">Teaching</span>
						<span className="sr-only">create a new teaching session</span>
					</button>
					<button
						type="button"
						data-new-session-door=""
						data-testid="new-session-practice"
						title="Practice"
						onClick={() => router.push("/chat/new?mode=practice")}
						className={SESSION_DOOR_CLASS}
					>
						<DumbbellIcon className="size-4 shrink-0" />
						<span className="min-w-0 truncate">Practice</span>
						<span className="sr-only">create a new practice session</span>
					</button>
					{/* Every session kind is a door (owner C3): plugin kinds
					    follow the native pair, in plugin order. */}
					{catalog.sessionKinds.map((kind) => (
						<button
							key={kind.id}
							type="button"
							data-new-session-door=""
							data-testid={`new-session-kind-${kind.id}`}
							title={kind.label}
							onClick={() => router.push(`/chat/new?kind=${encodeURIComponent(kind.id)}`)}
							className={SESSION_DOOR_CLASS}
						>
							<SessionKindIcon icon={kind.icon} className="size-4" />
							<span className="min-w-0 truncate">{kind.label}</span>
							<span className="sr-only">create a new {kind.label} session</span>
						</button>
					))}
				</PluginSidebarActions>

				<div className="mx-3 mb-2 flex items-center gap-2">
					<span className="text-xs font-medium text-muted-foreground">Sessions</span>
					<span className="relative flex-1">
						<Input
							ref={searchRef}
							data-testid="session-search"
							value={query}
							onChange={(e) => {
								setQuery(e.target.value);
								// The list reorders under the query every keystroke —
								// a stale walk index would point at the wrong row.
								setKbdIndex(null);
							}}
							// THE SEARCH OWNS THE WALK (owner, 2026-10-10 — the
							// retired Alt+↑/↓/↵ cycle's successor): ↑/↓ cycle the
							// filtered rows (wrap), Enter opens the walked row —
							// or the FIRST match when nothing is walked (the
							// quick-open pattern) — then blurs (focus returns to
							// the app per the Enter law; the query stays for
							// re-searching). Esc leaves the search (owner,
							// keyboard wave): blur back to normal, and claim the
							// key so the window Esc chain (dictation / abort)
							// doesn't also fire.
							onKeyDown={(e) => {
								if (e.key === "Escape") {
									if (!interactions.isElementEligible(e.currentTarget)) return;
									interactions.claimEscape(e);
									e.stopPropagation();
									e.currentTarget.blur();
									return;
								}
								// Modified keys belong to the surface (⇧↵ etc.).
								if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
								const n = shown?.length ?? 0;
								if (n === 0) return;
								if (e.key === "ArrowDown" || e.key === "ArrowUp") {
									// The rows move, not the caret.
									e.preventDefault();
									const dir = e.key === "ArrowDown" ? 1 : -1;
									setKbdIndex((i) =>
										i === null || i >= n ? (dir === 1 ? 0 : n - 1) : (i + dir + n) % n,
										);
									return;
								}
								if (e.key === "Enter") {
									const target = shown![kbdIndex !== null && kbdIndex < n ? kbdIndex : 0];
									if (!target) return;
									e.preventDefault();
									if (overlay) close();
									onOpenSession(target);
									setKbdIndex(null);
									e.currentTarget.blur();
								}
							}}
							placeholder="Search…"
							aria-label="Search sessions"
							className="h-10 md:h-6 rounded-xl md:rounded-sm border-control-edge bg-control pl-8 md:pl-7 text-base md:text-xs placeholder:text-muted-foreground"
						/>
						<SearchIcon className="pointer-events-none absolute left-2.5 md:left-1.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/70" />
					</span>
					{organization && (
						<Hint label="Add folder" side="bottom">
							<button
								type="button"
								aria-label="Add folder"
								data-testid="sidebar-add-folder"
								onClick={() => setCreatingFolder({ parentId: null })}
								className="flex size-9 md:size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
							>
								<FolderPlusIcon className="size-4" />
							</button>
						</Hint>
					)}
				</div>

				{/* The kind filter, HEADING THE LIST (owner round 8b,
				    2026-10-05 — moved below the search): it scopes what the
				    list shows, so it sits directly above it as a caption row;
				    search stays the top muscle-memory target. Order: Teaching /
				    Practice / plugin kinds / All — the real modes first, "All" as the escape
				    hatch on the right, mirroring the create-buttons above.
				    Persisted client-side. */}
				<div data-testid="session-kind-filter-band" className="pb-2">
				<div className="mx-3 flex flex-wrap items-center gap-0.5 rounded-xl md:rounded-md border border-control-edge bg-control p-0.5" data-testid="session-kind-filter">
					{filters.map((f) => (
						<button
							key={f}
							type="button"
							data-testid={`kind-filter-${f}`}
							aria-pressed={kindFilter === f}
							onClick={() => setFilter(f)}
							className={cn(
								"min-w-0 max-w-full truncate rounded-lg md:rounded-sm px-2 py-1 max-md:min-h-9 text-xs font-medium transition-colors",
								filters.length > 3 ? "flex-auto" : "flex-1",
								kindFilter === f
									? "bg-row-selected text-foreground"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{f === "teach" ? "Teaching" : f === "all" ? "All" : f === "practice" ? "Practice" : sessionKindOf(catalog, f)?.label ?? f}
						</button>
					))}
				</div>
				</div>

				{folderFailure && (
					<div role="alert" data-testid="sidebar-folder-error" className="mx-3 mt-2 flex items-start gap-2 text-xs text-error">
						<span className="min-w-0 flex-1">{folderFailure}</span>
						<button type="button" onClick={clearFolderFailure} className="shrink-0 text-muted-foreground hover:text-foreground">Dismiss</button>
					</div>
				)}

				{/* The bar overlays the rows (owner polish round): rules and
				    highlights run to the edge; it shows while scrolling/hovering. */}
				<OverlayScrollArea scrollRef={listRef} data-testid="session-list" className="flex flex-col" {...folderDrop.containerProps}>
					{(creatingFolder?.parentId === null || (rows !== null && rows.length > 0)) && (
						// isolate: the folder rules sit at z-10 above the rows; keep that
						// inside this list so they don't paint over a floating side question
						// dragged over the sidebar.
						<div data-testid="session-rows" className="isolate px-2">
							{creatingFolder?.parentId === null && (
								<NewFolderRow depth={0} compact={compactSessionList} onDone={() => setCreatingFolder(null)}
									onCreate={(name) => changeFolders({ action: "create-folder", name, parentId: null })} />
							)}
							{renderTree(tree ?? [], 0)}
						</div>
					)}
					{rows === null ? (
						<LoadingIndicator size="section" label="Loading…" />
					) : rows.length === 0 && (
						<div className="px-4 py-4 text-xs text-muted-foreground">
							{query.trim() ? "No sessions match." : "No sessions yet."}
						</div>
					)}
					{/* Empty space below the list: drop here to move out of all folders. */}
					{organization && (
						<div data-testid="sidebar-root-drop" aria-label="Move outside folders" data-drop-active={folderDrop.dropTarget === null}
							className={cn("min-h-16 flex-1 transition-colors", folderDrop.dropTarget === null && "bg-row-selected")}
							{...folderDrop.dropProps(null)} />
					)}
				</OverlayScrollArea>

					{/* Background agents (owner, sidebar round): the section is
					    ALWAYS here — empty means empty (the header sits alone); it
					    populates and grows when processes run. The session list is
					    flex-1, so this pins to the bottom. Sidebar closed = the
					    learner opted out (no ambient signal, user decision). */}
					<ActivitySection />

					{/* Settings entry (settings-app wave): same row language as
					    New session — quiet, bottom-pinned, opens the centered
					    dialog (also mod+, in the keyboard registry). */}
					<div className="lh-sidebar-footer px-3 pb-3 pt-1 max-md:border-t max-md:border-border/50 max-md:pt-2">
						<Hint label="Settings" action="open-settings" side="right">
							<button
								type="button"
								onClick={() => {
									if (overlay) close();
									openSettings();
								}}
								data-testid="settings-entry"
								className="flex max-md:min-h-11 max-md:w-full max-md:rounded-xl max-md:px-3 max-md:text-sm max-md:normal-case max-md:tracking-normal max-md:text-foreground items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground active:bg-row-pressed"
							>
								<SettingsIcon className="size-4" />
								Settings
							</button>
						</Hint>
					</div>
				</div>

				{/* The context menu (wave 6 + the extraction-UX redesign): the
				    coverage block above, then exactly two management actions
				    (owner ruling — no more). MenuShell owns placement/focus/arrow
				    cycling; the dismissal effect above owns the contract. */}
				{ctxChatId !== null && (
					<MenuShell onClose={() => { setCtxChatId(null); return "closed"; }}
						anchorRef={ctxAnchorRef}
						testid="session-context-menu"
						preferredSide="down"
						menuClass="flex w-52 flex-col gap-0.5 rounded-xl border lh-menu-surface p-2 text-xs shadow-xl"
					>
						{/* The two management actions first, then the extraction block
						    (owner refinement round, 2026-09-24): Rename/Delete stay at the
						    top, the coverage numbers + Extract affordance sit below the
						    hairline — the block is info + a stateful affordance, the
						    actions above it. Fetched on menu open (the block mounts WITH
						    the menu); 409 = benign. Renders nothing on a failed read. */}
						<button
							type="button"
							data-testid="ctx-rename"
							onClick={() => {
								setRenamingId(ctxChatId);
								setCtxChatId(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 max-md:min-h-10 max-md:py-2 text-left text-foreground transition-colors hover:bg-row-hover"
						>
							Rename
						</button>
						{/* Export as Markdown (owner, release polish 2026-10-06): the
					    session-markdown engine's user-facing debut — same-origin
						    anchor download; the route's Content-Disposition names the
						    file. Sits with the management actions, above Delete (the
						    destructive action stays last — the danger-fence law). */}
						<button
							type="button"
							data-testid="ctx-export-md"
							onClick={() => {
								const chatId = ctxChatId;
								setCtxChatId(null);
								const a = document.createElement("a");
								a.href = `/api/chats/${chatId}/markdown`;
								a.download = ""; // the route's filename wins
								document.body.appendChild(a);
								a.click();
								a.remove();
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 max-md:min-h-10 max-md:py-2 text-left text-foreground transition-colors hover:bg-row-hover"
						>
							Export as Markdown…
						</button>
						<button
							type="button"
							data-testid="ctx-delete"
							onClick={() => {
								const target = chats?.find((c) => c.id === ctxChatId);
								if (target) setDeleting(target);
								setCtxChatId(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 max-md:min-h-10 max-md:py-2 text-left text-destructive transition-colors hover:bg-destructive/10"
						>
							Delete…
						</button>
						{chats?.some((c) => c.id === ctxChatId && c.kind !== "practice" && c.hasRecord !== false) && (
							<>
								<div className="my-0.5 border-t border-border/60" aria-hidden="true" />
								<CoverageMenuBlock chatId={ctxChatId} />
							</>
						)}
					</MenuShell>
				)}

				{/* The folder menu (approved plan): Rename, New subfolder, Delete.
				    Delete only removes folders that are empty everywhere and
				    otherwise explains why, keeping the menu open. */}
				{ctxFolderId !== null && (
					<MenuShell onClose={() => { setCtxFolderId(null); return "closed"; }}
						anchorRef={folderAnchorRef}
						testid="folder-context-menu"
						preferredSide="down"
						menuClass="flex w-52 flex-col gap-0.5 rounded-xl border lh-menu-surface p-2 text-xs shadow-xl"
					>
						<button
							type="button"
							data-testid="folder-ctx-rename"
							onClick={() => { setRenamingFolderId(ctxFolderId); setCtxFolderId(null); }}
							className="flex items-center rounded-lg px-2.5 py-1.5 max-md:min-h-10 max-md:py-2 text-left text-foreground transition-colors hover:bg-row-hover"
						>
							Rename
						</button>
						<button
							type="button"
							data-testid="folder-ctx-new-subfolder"
							onClick={() => {
								const id = ctxFolderId;
								setCtxFolderId(null);
								if (searching) setSearchFolds((previous) => ({ query, ids: new Set([...(previous.query === query ? previous.ids : [])].filter((f) => f !== id)) }));
								else setFolderOpen(id, true);
								setCreatingFolder({ parentId: id });
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 max-md:min-h-10 max-md:py-2 text-left text-foreground transition-colors hover:bg-row-hover"
						>
							New subfolder
						</button>
						<button
							type="button"
							data-testid="folder-ctx-delete"
							onClick={() => deleteFolder(ctxFolderId)}
							className="flex items-center rounded-lg px-2.5 py-1.5 max-md:min-h-10 max-md:py-2 text-left text-muted-foreground/80 transition-colors hover:bg-row-hover hover:text-foreground"
						>
							Delete
						</button>
					</MenuShell>
				)}

				{/* The two-option delete dialog (wave 6) — portaled to body
				    by the component itself, lives here for state locality. */}
				<DeleteSessionDialog
					chat={deleting}
					record={recordOfKind(catalog, deleting?.kind, deleting?.hasRecord)}
					onClose={() => setDeleting(null)}
					onDeleted={onDeleted}
				/>
				<DeleteFolderDialog
					folder={deletingFolder}
					onClose={() => setDeletingFolder(null)}
					onStale={(message) => {
						setDeletingFolder(null);
						reportFolderFailure(message);
					}}
					onDeleted={onFolderDeleted}
				/>
			</aside>
	);
});

/** The overlay already rendering the destination's pending chat, if any. */
export const SidebarChatPreviewIdContext = createContext<string | null>(null);

/** The app frame: sidebar inline + content. Rendered once in the root layout. */
export function AppShell({ children }: { children: React.ReactNode }) {
 const { open, overlay, openOverlay, close } = useSidebar();
 const openOverlayRef = useRef(openOverlay); openOverlayRef.current = openOverlay;
 const closeRef = useRef(close); closeRef.current = close;
 const openRef = useRef(open); openRef.current = open;
 useEffect(() => {
  if (!overlay) return;
  let gesture: {
   mode: "open" | "close";
   startX: number;
   startY: number;
   startTime: number;
   lastX: number;
   lastY: number;
   locked: boolean;
  } | null = null;
  const resetAsideTransform = () => {
   const aside = document.querySelector<HTMLElement>("[data-session-sidebar]");
   if (aside) {
    aside.style.transition = "";
    aside.style.transform = "";
   }
  };
  const onTouchStart = (event: TouchEvent) => {
   if (event.touches.length !== 1) {
    gesture = null;
    return;
   }
   const touch = event.touches[0]!;
   const isOpen = openRef.current;
   if (!isOpen) {
    if (event.target instanceof Element && event.target.closest("[data-sidebar-swipe-ignore]")) return;
    const hasModal = Boolean(document.querySelector('[role="dialog"]:not([data-session-sidebar])'));
    if (!shouldStartEdgeSidebarSwipe({ clientX: touch.clientX, overlay: true, open: false, hasModalDialog: hasModal })) return;
    gesture = { mode: "open", startX: touch.clientX, startY: touch.clientY, startTime: Date.now(), lastX: touch.clientX, lastY: touch.clientY, locked: false };
   } else {
    const target = event.target instanceof Element ? event.target : null;
    const aside = document.querySelector<HTMLElement>("[data-session-sidebar]");
    if (!aside || !target || (!aside.contains(target) && touch.clientX > aside.getBoundingClientRect().right + 32)) return;
    gesture = { mode: "close", startX: touch.clientX, startY: touch.clientY, startTime: Date.now(), lastX: touch.clientX, lastY: touch.clientY, locked: false };
   }
  };
  const onTouchMove = (event: TouchEvent) => {
   if (!gesture || event.touches.length !== 1) return;
   const touch = event.touches[0]!;
   const dx = touch.clientX - gesture.startX;
   const dy = touch.clientY - gesture.startY;
   gesture.lastX = touch.clientX;
   gesture.lastY = touch.clientY;
   if (!gesture.locked) {
    if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) {
     gesture = null;
     resetAsideTransform();
     return;
    }
    const horizontalProgress = gesture.mode === "open" ? dx : -dx;
    if (horizontalProgress > 10 && horizontalProgress > Math.abs(dy) * 1.15) {
     gesture.locked = true;
    } else {
     return;
    }
   }
   // Claim horizontal edge swipe in capture phase before inner code scrollers.
   if (event.cancelable) event.preventDefault();
   if (gesture.mode === "close") {
    const aside = document.querySelector<HTMLElement>("[data-session-sidebar]");
    if (aside) {
     aside.style.transition = "none";
     aside.style.transform = `translateX(${Math.min(0, dx)}px)`;
    }
   }
  };
  const onTouchEnd = () => {
   if (!gesture) return;
   const current = gesture;
   gesture = null;
   resetAsideTransform();
   if (!current.locked) return;
   const dx = current.lastX - current.startX;
   const dy = current.lastY - current.startY;
   const durationMs = Date.now() - current.startTime;
   if (shouldCommitSidebarSwipe({ dx, dy, durationMs, direction: current.mode })) {
    if (current.mode === "open") openOverlayRef.current();
    else closeRef.current();
   }
  };
  window.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
  window.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
  window.addEventListener("touchend", onTouchEnd, { capture: true, passive: true });
  window.addEventListener("touchcancel", onTouchEnd, { capture: true, passive: true });
  return () => {
   resetAsideTransform();
   window.removeEventListener("touchstart", onTouchStart, { capture: true });
   window.removeEventListener("touchmove", onTouchMove, { capture: true });
   window.removeEventListener("touchend", onTouchEnd, { capture: true });
   window.removeEventListener("touchcancel", onTouchEnd, { capture: true });
  };
 }, [overlay]);
 useEffect(() => {
  if (!open || !overlay) return;
  const previous = document.activeElement as HTMLElement | null;
  const aside = document.querySelector<HTMLElement>("[data-session-sidebar]");
  aside?.querySelector<HTMLElement>("button[aria-label='Close sidebar']")?.focus();
  const onKey = (event: KeyboardEvent) => {
   if (document.querySelector('[role="dialog"]:not([data-session-sidebar])')) return;
   if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeRef.current(); }
   if (event.key === "Tab") {
    const controls = Array.from(aside?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), [tabindex="0"]') ?? []).filter(el => el.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
   }
  };
  document.addEventListener("keydown", onKey);
  return () => {
   document.removeEventListener("keydown", onKey);
   // On coarse-pointer touch devices (iOS), avoid restoring focus into a text
   // input/composer when dismissing the overlay sidebar so the keyboard doesn't pop up.
   const isCoarse = typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
   const isTextEntry = Boolean(previous && (previous.tagName === "INPUT" || previous.tagName === "TEXTAREA" || previous.isContentEditable));
   if (previous?.isConnected && !(isCoarse && isTextEntry)) previous.focus();
  };
 }, [open, overlay]);
	const [contentRoot, setContentRoot] = useState<HTMLElement | null>(null);
	const pathname = usePathname();
	const router = useRouter();
	const [destination, setDestination] = useOptimistic<ChatListItem | null>(null);
	const [arrival, setArrival] = useState<ChatListItem | null>(null);
	const routeContent = useRef<HTMLDivElement>(null);
	const preview = destination ?? (arrival && pathname === `/chat/${encodeURIComponent(arrival.id)}` ? arrival : null);
	// Warm the lazy CachedTranscript module whenever the sidebar is open so
	// tapping a cached session never flashes a Suspense loading fallback.
	useEffect(() => {
		if (open) preloadCachedTranscript();
	}, [open]);
	// Keep the single SessionPending overlay mounted continuously across the URL
	// commit, Next's loading.tsx handoff, and Chat's pre-paint bottom-scroll &
	// dock measurement so opening a session never flashes intermediate states.
	useLayoutEffect(() => {
		const root = routeContent.current;
		if (!arrival || destination || !root) return;
		const reveal = () => {
			if (!preview || isRouteContentReadyForReveal(root, arrival.id)) {
				setArrival(null);
				return true;
			}
			return false;
		};
		if (reveal()) return;
		const observer = new MutationObserver(reveal);
		observer.observe(root, {
			childList: true,
			attributes: true,
			subtree: true,
			attributeFilter: ["hidden", "data-chat-ready", "data-chat-id"],
		});
		const fallback = window.setTimeout(() => {
			// If Next.js is still actively streaming loading.tsx, stay covered
			// until the route resolves; otherwise fail open cleanly.
			const stillLoadingRoute = Boolean(
				root.querySelector('[data-testid="chat-route-loading"]') &&
				!root.querySelector("[data-chat-ready]"),
			);
			if (!stillLoadingRoute) setArrival(null);
		}, CHAT_REVEAL_FALLBACK_MS);
		return () => {
			window.clearTimeout(fallback);
			observer.disconnect();
		};
	}, [arrival, destination, preview]);
	const openSession = useCallback((chat: ChatListItem) => {
		preloadCachedTranscript();
		const href = `/chat/${encodeURIComponent(chat.id)}`;
		startTransition(() => {
			const next = pathname === href ? null : chat;
			setDestination(next);
			setArrival(next);
			router.push(href);
		});
	}, [pathname, router, setDestination]);
	return (
		<HostRouteLifetimeProvider pathname={pathname}>
		<HostContentRootContext.Provider value={contentRoot}>
			<InteractionLayersProvider><SettingsDialogProvider>
				{overlay && open && <button type="button" tabIndex={-1} aria-label="Close sidebar backdrop" onClick={close} className="fixed inset-0 z-40 bg-background/70" />}
				<SessionsSidebar onOpenSession={openSession} />
				<div inert={overlay && open} className="relative isolate h-full min-w-0 flex-1"><FilePathDropZone className="h-full" onContentRoot={setContentRoot}>
					{preview && <div className="absolute inset-0 z-10 bg-background"><SessionPending key={preview.id} id={preview.id} selection={preview} /></div>}
					<div ref={routeContent} inert={Boolean(preview)} className="h-full">
						<SidebarChatPreviewIdContext.Provider value={preview?.id ?? null}>
							{destination ? null : children}
						</SidebarChatPreviewIdContext.Provider>
					</div>
				</FilePathDropZone></div>
				{/* The single document-level keydown listener (keyboard wave A) —
				    after the content in the tree, but it's window-level so order only
				    matters for the events it dispatches, never for DOM priority. */}
				<KeyboardShortcuts />
				<PluginWidgets />
				<StartupMessage />
			</SettingsDialogProvider></InteractionLayersProvider>
		</HostContentRootContext.Provider>
		</HostRouteLifetimeProvider>
	);
}
