/**
 * Pure session-opening transition helpers shared between SidebarLayout,
 * SessionPending, and Chat so navigating into a chat never flashes intermediate
 * loading remounts, top-of-transcript (`scrollTop = 0`) frames, or premature
 * scroll-to-bottom buttons.
 */

/** Maximum time SidebarLayout holds its pending overlay before failing open. */
export const CHAT_REVEAL_FALLBACK_MS = 1200;

/** Maximum time Chat waits for its scroller/layout to settle before failing open. */
export const CHAT_SETTLE_FALLBACK_MS = 280;

/**
 * Whether Chat can paint its viewport immediately on mount without waiting for
 * an initial bottom-scroll snap.
 *
 * Empty sessions and explicit `#hash` links do not need a bottom snap; populated
 * sessions hold the viewport hidden until the layout effect snaps `scrollTop`
 * to the bottom so frame 1 never flashes `scrollTop = 0`.
 */
export function shouldRevealChatViewport(opts: {
	hasMessages: boolean;
	hasHash: boolean;
	scrollSettled: boolean;
}): boolean {
	if (!opts.hasMessages || opts.hasHash) return true;
	return opts.scrollSettled;
}

/**
 * Whether `routeContent` inside `SidebarLayout` is settled and ready to replace
 * the single `SessionPending` overlay.
 *
 * - Empty route container (Next.js still committing children) -> false.
 * - Next.js `app/chat/[id]/loading.tsx` (`[data-testid="chat-route-loading"]`)
 *   mounted as the visible surface -> false (prevents overlay -> loading.tsx
 *   double-mount blink).
 * - `<Chat>` surface with `data-chat-ready` present:
 *     - If `arrivalId` is known and `data-chat-id` does not match, it is still
 *       a stale previous session -> false.
 *     - Ready iff `data-chat-ready="true"` (scroller attached, dock measured,
 *       initial bottom scroll snapped).
 * - Any other non-loading destination route (e.g. not-found or home) -> true.
 */
export function isRouteContentReadyForReveal(
	root: Element | null,
	arrivalId: string | null,
): boolean {
	if (!root) return false;
	const visibleChild = root.querySelector(":scope > :not(script, style, link, template, [hidden])");
	if (!visibleChild) return false;

	const loadingSurface =
		visibleChild.matches?.('[data-testid="chat-route-loading"]')
			? visibleChild
			: root.querySelector('[data-testid="chat-route-loading"]');
	const chatSurface = root.querySelector("[data-chat-ready]");

	// While Next.js is still showing loading.tsx (and Chat has not mounted),
	// keep SidebarLayout's existing SessionPending overlay mounted cleanly.
	if (loadingSurface && !chatSurface) return false;

	if (chatSurface) {
		const mountedId = chatSurface.getAttribute("data-chat-id");
		if (arrivalId && mountedId && mountedId !== arrivalId) return false;
		return chatSurface.getAttribute("data-chat-ready") === "true";
	}

	return true;
}

/**
 * Default dock reserve height (px) for cached transcript previews when no
 * measured `dockReserve` has been persisted yet.
 */
export function defaultCachedDockReserve(isMobileViewport: boolean): number {
	return isMobileViewport ? 76 : 136;
}
