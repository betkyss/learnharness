// Prompts live in prompt_engineering/agents/<agent>/{SYSTEM_PROMPT.md, USER_PROMPT_<name>.md}, never inline in code.
// Variables are {{name}}; a missing variable throws, and every user prompt carries a "## Definition Of Done".
import { readFileSync } from "node:fs";
import { join } from "node:path";

export class PromptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PromptError";
  }
}

const VAR = /\{\{\s*(\w+)\s*\}\}/g;

export function promptVariables(text: string): string[] {
  return [...new Set([...text.matchAll(VAR)].map((m) => m[1]))].sort();
}

export function renderTemplate(text: string, vars: Record<string, unknown>, label = "prompt"): string {
  const missing = promptVariables(text).filter((name) => vars[name] === undefined);
  if (missing.length) throw new PromptError(`${label} is missing variables: ${missing.join(", ")}`);
  return text.replace(VAR, (_, name: string) => {
    const value = vars[name];
    return typeof value === "string" ? value : JSON.stringify(value, null, 2);
  });
}

/** Push every markdown heading down one level (## Purpose becomes ### Purpose), outside code fences, so a prompt nests
 *  under a wrapper's own heading: a cron job's sections sit under the cron wrapper's ## Job. */
export function nestHeadings(text: string): string {
  let fence = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      return !fence && /^#{1,5}\s/.test(line) ? `#${line}` : line;
    })
    .join("\n");
}

export function readPrompt(root: string, agent: string, file: string): string {
  const text = readFileSync(join(root, agent, file), "utf8");
  if (file.startsWith("USER_PROMPT_") && !/^##\s+Definition Of Done\s*$/m.test(text))
    throw new PromptError(`${agent}/${file} has no "## Definition Of Done" section`);
  return text;
}

export function loadPrompt(root: string, agent: string, file: string, vars: Record<string, unknown>): string {
  return renderTemplate(readPrompt(root, agent, file), vars, `${agent}/${file}`).trim();
}
