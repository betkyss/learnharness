"use client";

import { LoadingIndicator } from "@/components/braille-spinner";
import { SidebarToggle } from "@/components/sidebar";

/** Instant route-transition shell for /chat/new (eliminates stale-screen stickiness on tap). */
export default function NewChatLoading() {
	return (
		<div className="relative flex h-[var(--vvh,var(--lh-app-height,100dvh))] flex-col bg-background">
			<header className="lh-drag lh-floating-header pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center gap-3 px-4 py-2">
				<span className="pointer-events-auto">
					<SidebarToggle />
				</span>
			</header>
			<LoadingIndicator size="page" label="Loading new session…" />
		</div>
	);
}
