// The conversation prompt: how the team talks, in one file every member's prompt carries (the `conversation` section of
// the team extension). The engineer edits it in Settings > Team > Conversation Prompt; any agent with tsf_settings
// conversation_prompt and the CLI (tsf team prompt set) write the same file.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PromptError, renderTemplate } from "#durable";

export const CONVERSATION_PROMPT = "CONVERSATION_PROMPT.md";

/** prompt_engineering/team/CONVERSATION_PROMPT.md */
export const conversationPromptFile = (promptsDir: string): string => join(promptsDir, "team", CONVERSATION_PROMPT);

export function readConversationPrompt(file: string): string {
  return readFileSync(file, "utf8");
}

/** Replace it. It must render with a member's variables; every member reads it from its next request. */
export function writeConversationPrompt(file: string, template: string, vars: Record<string, string>): void {
  if (!template.trim()) throw new PromptError("The conversation prompt cannot be empty.");
  renderTemplate(template, vars, CONVERSATION_PROMPT);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, template.endsWith("\n") ? template : `${template}\n`);
}
