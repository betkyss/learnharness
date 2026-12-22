# Themes

A theme is a set of CSS variables. One click in Settings > Theme restyles the whole factory, and every generated page gets the same variables, so pages follow.

Shipped: **Factory** (default, the dark pink look of the durable agent apps), Midnight, Ember, Terminal, Synthwave (dark purple, neon magenta), Blueprint (deep blue, cyan, square corners), Paper (light) and Glacier (light, cool blue).

```bash
tsf settings set theme=midnight
```

## Add one

1. Add an entry to `THEMES` in `.tsf/apps/shared/src/themes.ts`: `id` (kebab-case), `name`, `mode` (`dark` or `light`) and every variable (`bg`, `panel`, `raised`, `line`, `text`, `muted`, `faint`, `accent`, `accentSoft`, `onAccent`, `ok`, `warn`, `bad`, `radius`, `sans`, `mono`).
2. Check contrast: `text` on `bg` and `onAccent` on `accent` must read clearly; `muted` and `faint` step down from `text`.
3. `just tsf build` (client) and `just tsf restart` (the server validates theme ids).
4. Pick it in Settings > Theme, then open a page: cards, badges, charts and buttons must all read well.

Never hard-code colors in the client or in pages; use the variables so every theme works.

## Custom themes

No code needed: Settings > Theme > **Create theme** opens an editor with a name, the theme to start from, dark or light, the font, the corner radius, all thirteen colors and a live preview. "Use it now" switches to it on save. Custom themes follow the built-in ones in the list, each with edit and delete.

- **Stored** in the team settings (`.tsf/settings.json` `look.customThemes`, with the active theme in `look.theme`), so every member shares them; each member wears its own subtle variant ([team.md](team.md#member-themes-and-the-look)). A custom theme is `{ id, name, mode, colors, radius, font }`. Colors must be hex, `radius` is 0 to 24 pixels, `font` is `sans` or `mono`. Those limits keep any value from breaking out of the CSS it lands in.
- **The agent**: `tsf_themes` (list, create from a `base` with only the colors that change, update, delete, `apply`).
- **A terminal**: `tsf themes`, `tsf themes add --name Forest --base midnight --file colors.json --apply` (the file holds `{ "colors": { "accent": "#7bd88f" } }` and any other fields), `tsf themes update <id> --file theme.json`, `tsf themes rm <id>`.
- **The API**: `GET`, `POST /v1/themes`, `PATCH`, `DELETE /v1/themes/:id`.

Deleting the theme in use switches the factory to the default. Promote a custom theme to built-in by copying it into `THEMES` in `themes.ts`.
