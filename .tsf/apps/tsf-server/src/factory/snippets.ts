// Snippets: pieces of the system prompt kept in settings.json and appended after SYSTEM_PROMPT.md while enabled. The UI,
// the agent (tsf_snippets), the CLI and the API all change them here, so each one is checked the same way: its shape,
// a unique id, and variables the prompt knows.
import { slug, type Snippet } from "@tsf/shared";
import { renderTemplate } from "#durable";
import { SettingsError, type SettingsStore } from "./settings.ts";

export class SnippetService {
  private readonly settings: SettingsStore;
  private readonly vars: () => Record<string, string>;

  constructor(settings: SettingsStore, vars: () => Record<string, string>) {
    this.settings = settings;
    this.vars = vars;
  }

  list(): Snippet[] {
    return this.settings.get().snippets;
  }

  get(id: string): Snippet | undefined {
    return this.list().find((s) => s.id === id);
  }

  /** Every enabled snippet, rendered with the prompt's variables, in order. */
  render(): string | undefined {
    const parts = this.list()
      .filter((s) => s.enabled)
      .map((s) => renderTemplate(s.text, this.vars(), `Snippet ${s.id}`).trim());
    return parts.length ? parts.join("\n\n") : undefined;
  }

  create(input: { id?: string; title: string; text: string; enabled?: boolean }): Snippet {
    const id = slug(input.id || input.title || "");
    if (!id) throw new SettingsError("A snippet needs a title.");
    if (this.get(id)) throw new SettingsError(`A snippet "${id}" already exists. Update it, or pick another title.`);
    const snippet = this.check({ id, title: input.title, text: input.text, enabled: input.enabled !== false });
    this.settings.setSnippets([...this.list(), snippet]);
    return this.get(id)!;
  }

  update(id: string, change: { title?: string; text?: string; enabled?: boolean }): Snippet {
    const current = this.get(id);
    if (!current) throw new SettingsError(`No snippet "${id}". Snippets: ${this.list().map((s) => s.id).join(", ") || "none"}.`);
    const next = this.check({
      ...current,
      ...(change.title !== undefined ? { title: change.title } : {}),
      ...(change.text !== undefined ? { text: change.text } : {}),
      ...(change.enabled !== undefined ? { enabled: change.enabled } : {}),
    });
    this.settings.setSnippets(this.list().map((s) => (s.id === id ? next : s)));
    return this.get(id)!;
  }

  delete(id: string): void {
    if (!this.get(id)) throw new SettingsError(`No snippet "${id}".`);
    this.settings.setSnippets(this.list().filter((s) => s.id !== id));
  }

  private check(snippet: Snippet): Snippet {
    renderTemplate(snippet.text ?? "", this.vars(), `Snippet ${snippet.id}`);
    return snippet;
  }
}
