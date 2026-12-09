// Shared by every extension: a prompt section read from a .md file at render time, with the factory's variables
// filled in. Editing the file changes the next request; no restart.
import { readFileSync } from "node:fs";
import { section, type PromptSection } from "@earendil-works/pi-durable";
import { renderTemplate } from "#durable";
import { promptVars } from "../src/factory/agent.ts";
import type { FactoryDeps } from "../src/factory/deps.ts";

/** Each file-backed section's file, by key: where the prompt view says a section comes from. */
export const SECTION_FILES = new Map<string, string>();

export function fileSection(key: string, file: string, deps: FactoryDeps, extra?: (conversationId: number) => Record<string, string> | undefined): PromptSection {
  SECTION_FILES.set(key, file);
  return section(
    key,
    (input) => {
      const text = readFileSync(file, "utf8");
      try {
        const more = extra?.(input.conversationId as number);
        if (extra && !more) return undefined;
        return renderTemplate(text, { ...promptVars(deps), ...more }, file).trim();
      } catch (error) {
        deps.log.warn("prompt.render_failed", { file, error: String(error) });
        return text.trim();
      }
    },
    { tag: false },
  );
}
