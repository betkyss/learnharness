"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { readTextDraft, writeTextDraft } from "./text-draft-storage";

export function useTextDraft(key: string) {
	const [value, setValue] = useState("");
	const ref = useRef("");
	useLayoutEffect(() => {
		const saved = readTextDraft(key);
		ref.current = saved;
		setValue(saved);
	}, [key]);
	const change = useCallback((next: string) => {
		ref.current = next;
		writeTextDraft(key, next);
		setValue(next);
	}, [key]);
	return { value, ref, change };
}
