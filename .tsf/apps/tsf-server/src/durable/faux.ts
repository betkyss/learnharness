// A scripted faux model: free, deterministic agent runs for tests and offline demos (TSF_PROVIDER=faux).
// Rules see the request (system sections, the last user text, tool results since it) and return the next assistant
// message, or undefined to let the next rule try. The last resort echoes the user.
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { MutableModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";

export interface FauxTurn {
  messages: Message[];
  /** System text: leading content plus every section seen so far. */
  system: string;
  lastUser: string;
  /** Tool results since the last user message, oldest first. */
  results: { name: string; text: string; isError: boolean }[];
  /** Tool calls since the last user message, oldest first. */
  calls: { name: string; arguments: Record<string, unknown> }[];
}

export type FauxRule = (turn: FauxTurn) => AssistantMessage | undefined;

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((c: { type: string; text?: string }) => (c.type === "text" ? (c.text ?? "") : "")).join("")
      : "";

export function readTurn(messages: Message[]): FauxTurn {
  const sections: Record<string, string> = {};
  let system = "";
  for (const m of messages) {
    if (m.role !== "system") continue;
    system += textOf(m.content);
    for (const [key, value] of Object.entries((m as { sections?: Record<string, string | null> }).sections ?? {})) {
      if (value === null) delete sections[key];
      else sections[key] = value;
    }
  }
  system += Object.values(sections).join("\n");
  let lastUserIndex = -1;
  messages.forEach((m, i) => {
    if (m.role === "user") lastUserIndex = i;
  });
  const since = messages.slice(lastUserIndex + 1);
  return {
    messages,
    system,
    lastUser: lastUserIndex >= 0 ? textOf(messages[lastUserIndex].content).trim() : "",
    results: since
      .filter((m) => m.role === "toolResult")
      .map((m) => ({
        name: (m as { toolName: string }).toolName,
        text: textOf(m.content),
        isError: (m as { isError: boolean }).isError,
      })),
    calls: since.flatMap((m) =>
      m.role === "assistant"
        ? m.content
            .filter((b) => b.type === "toolCall")
            .map((b) => ({ name: (b as { name: string }).name, arguments: (b as { arguments: Record<string, unknown> }).arguments }))
        : [],
    ),
  };
}

export const say = (text: string): AssistantMessage => fauxAssistantMessage(fauxText(text));

export const call = (name: string, args: Record<string, unknown>, text = `Calling ${name}.`): AssistantMessage =>
  fauxAssistantMessage([fauxText(text), fauxToolCall(name, args as never)], { stopReason: "toolUse" });

export function installScriptedFaux(
  models: MutableModels,
  list: readonly { id: string; name: string; contextWindow: number }[],
  rules: readonly FauxRule[],
): void {
  const handle = fauxProvider({
    provider: "faux",
    models: list.map((m) => ({ ...m, maxTokens: 64_000 })),
    tokensPerSecond: 2000,
  });
  const reply = (context: { messages: Message[] }): AssistantMessage => {
    handle.appendResponses([reply as never]);
    const turn = readTurn(context.messages);
    for (const rule of rules) {
      const message = rule(turn);
      if (message) return message;
    }
    return say(`Echo: ${turn.lastUser}`);
  };
  handle.setResponses([reply as never]);
  models.setProvider(handle.provider);
}
