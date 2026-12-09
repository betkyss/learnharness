// The Tool Summary extension: no tools and no prompt section. While it is on, a cheap fast model sums up the agent's tool
// calls in one line every N calls (src/factory/summaries.ts), and the agent panel shows that line instead of the raw
// calls. Settings > Harness sets N and the grade; the agent changes them with tsf_settings (tool_summary).
import { defineExtension } from "@earendil-works/pi-durable";
import type { ExtensionEntry } from "../../src/factory/deps.ts";
import { TOOL_SUMMARY } from "../../src/factory/summaries.ts";

export function toolSummaryExtension(): ExtensionEntry {
  return {
    extension: defineExtension({ name: TOOL_SUMMARY }),
    title: "Tool Summary",
    description: "A Lightweight model sums up the agent's tool calls in one line every N calls, so the agent panel reads as work done. The raw calls stay one click away.",
  };
}
