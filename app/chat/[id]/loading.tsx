"use client";

import { useParams } from "next/navigation";
import { SessionPending } from "@/components/session-pending";

export default function ChatLoading() {
	const { id } = useParams<{ id: string }>();
	return <SessionPending id={id} />;
}
