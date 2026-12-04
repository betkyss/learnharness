// Custom themes: made in Settings > Theme, by the agent (tsf_themes), the CLI or the API, all through here. A new theme
// starts from an existing one (the current theme by default) and overrides what it names, so a caller can change one
// color without spelling out all thirteen. Kept in settings.json; deleting the active one switches to the default.
import {
  THEMES,
  allThemes,
  customThemeError,
  slug,
  themeById,
  themeToCustom,
  type CustomTheme,
  type ThemeColor,
} from "@tsf/shared";
import { SettingsError, type SettingsStore } from "./settings.ts";

export interface ThemeInput {
  id?: string;
  name?: string;
  mode?: CustomTheme["mode"];
  colors?: Partial<Record<ThemeColor, string>>;
  radius?: number;
  font?: CustomTheme["font"];
}

export class ThemeService {
  private readonly settings: SettingsStore;

  constructor(settings: SettingsStore) {
    this.settings = settings;
  }

  list(): { current: string; builtIn: { id: string; name: string; mode: string }[]; custom: CustomTheme[] } {
    const s = this.settings.get();
    return { current: s.theme, builtIn: THEMES.map((t) => ({ id: t.id, name: t.name, mode: t.mode })), custom: s.customThemes };
  }

  get(id: string): CustomTheme | undefined {
    return this.settings.get().customThemes.find((t) => t.id === id);
  }

  /** A new custom theme from `base` (default: the current theme) with the given changes. `apply` switches to it. */
  create(input: ThemeInput & { base?: string; apply?: boolean }): CustomTheme {
    const s = this.settings.get();
    const name = input.name?.trim();
    if (!name) throw new SettingsError("A theme needs a name.");
    const id = slug(input.id || name);
    if (allThemes(s.customThemes).some((t) => t.id === id)) throw new SettingsError(`A theme "${id}" already exists. Update it, or pick another name.`);
    if (input.base && !allThemes(s.customThemes).some((t) => t.id === input.base))
      throw new SettingsError(`No theme "${input.base}" to start from. Themes: ${allThemes(s.customThemes).map((t) => t.id).join(", ")}.`);
    const start = themeToCustom(themeById(input.base ?? s.theme, s.customThemes));
    const theme = this.check({ ...start, ...this.fields(input), colors: { ...start.colors, ...input.colors }, id, name: name.slice(0, 40) });
    this.settings.setCustomThemes([...s.customThemes, theme]);
    if (input.apply) this.settings.patch({ theme: id });
    return this.get(id)!;
  }

  update(id: string, change: ThemeInput): CustomTheme {
    const current = this.get(id);
    if (!current) throw new SettingsError(`No custom theme "${id}". Built-in themes cannot change; create a custom one from them.`);
    const next = this.check({
      ...current,
      ...this.fields(change),
      ...(change.name?.trim() ? { name: change.name.trim().slice(0, 40) } : {}),
      colors: { ...current.colors, ...change.colors },
    });
    this.settings.setCustomThemes(this.settings.get().customThemes.map((t) => (t.id === id ? next : t)));
    return this.get(id)!;
  }

  delete(id: string): void {
    if (!this.get(id)) throw new SettingsError(`No custom theme "${id}".`);
    this.settings.setCustomThemes(this.settings.get().customThemes.filter((t) => t.id !== id));
  }

  private fields(input: ThemeInput): Partial<CustomTheme> {
    return {
      ...(input.mode !== undefined ? { mode: input.mode } : {}),
      ...(input.radius !== undefined ? { radius: Number(input.radius) } : {}),
      ...(input.font !== undefined ? { font: input.font } : {}),
    };
  }

  private check(theme: CustomTheme): CustomTheme {
    const problem = customThemeError(theme);
    if (problem) throw new SettingsError(problem);
    return theme;
  }
}
