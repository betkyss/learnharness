"use client";

import { useContext } from "react";
import { useParams } from "next/navigation";
import { SessionPending } from "@/components/session-pending";
import { SidebarChatPreviewIdContext } from "@/components/sidebar";

export default function ChatLoading() {
	const { id } = useParams<{ id: string }>();
	const previewId = useContext(SidebarChatPreviewIdContext);
	// The sidebar already renders this transcript above the inert route.
	// Keep the loading marker for its reveal gate, but don't mount it twice.
	if (previewId === id) return <div data-testid="chat-route-loading" aria-hidden="true" />;
	return <SessionPending id={id} />;
}
