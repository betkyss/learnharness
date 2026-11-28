# Themes

**Settings → Appearance → Theme** sets the app's UI palette.
LearnHarness ships eleven presets: Default (this fork’s neutral dark palette), Catppuccin
Latte, Frappé, Macchiato and Mocha, Rosé Pine and Rosé Pine Dawn, Gruvbox Dark, Ivory, Pastel, and NvChad Onedark.
Each theme declares whether it is dark or light. The native window background
follows the effective background, including your override; native control symbols
choose a contrasting ink. Mermaid diagrams follow the theme's light/dark mode.
Generated figures keep their own colors and existing inversion controls. Plugins
that use the app's CSS tokens inherit them; plugin-specific palettes and artwork
are not rewritten.

Default uses the same twelve-color format and rendering rules as the other
presets. The T3 Code dark palette supplies its black background, dark gray
settings navigation and popovers (`#111111`), text (`#f5f5f5`) and blue accent (`#346bf1`). Filled chat actions use the accent. Keyboard focus uses a neutral outline.
The dark session sidebar uses a darker shade of the surface color and a fine grain.
The current session has a rounded highlight. A background override also changes the
fields and composer that blend the surface color with the canvas. Exporting and
importing Default preserves the effective palette.

Default's thin neutral-gray borders separate fields, cards and tables from the
dark surfaces; scrollbars share that border color. **High contrast** strengthens
the borders further. The green **Next problem** button chooses black or white
text to contrast with the effective success color, including color overrides.

## Overriding single colors

The **Colors** block under the theme grid has one field per theme color. A filled
field wins over the active theme; an empty field uses the theme's value, shown in
its hint. Overrides are kept when you switch themes, so a background you like
survives a change of palette. **Reset all** clears every override. If an older setup has a filled Background
field (for example `#000000`), clear that field to let each theme use its own
background. The black Default background comes from the preset and needs no
saved override.

`background`, `bold` and `italic` keep their pre-theme settings keys
(`appearance.background`, `mdRendering.boldColor`, `mdRendering.italicColor`), so
values set in older versions keep working.

## Theme files

**Export JSON** downloads the active theme with your overrides applied. Importing
that file back reproduces what is on screen. **Import JSON** accepts a file in this
shape:

```json
{
	"name": "My Theme",
	"mode": "dark",
	"colors": {
		"background": "#1e1e2e",
		"surface": "#313244",
		"border": "#45475a",
		"text": "#cdd6f4",
		"textMuted": "#a6adc8",
		"accent": "#cba6f7",
		"bold": "#b4befe",
		"italic": "#f5c2e7",
		"code": "#fab387",
		"error": "#f38ba8",
		"success": "#a6e3a1",
		"warning": "#f9e2af"
	}
}
```

All twelve colors are required, as `#rgb` or `#rrggbb` hex. `mode` is `"dark"` or
`"light"`. A file with a missing or invalid key is refused, and the error names
the key.

| Key | Where it shows |
|---|---|
| `background` | Chat canvas, settings windows and full-screen sheets |
| `surface` | Cards, settings navigation, floating menus and the darker fill used for controls and the composer |
| `border` | Card outlines, control edges and quieter dividers |
| `text` | Body text |
| `textMuted` | Secondary text and hints |
| `accent` | Primary actions and active switches |
| `bold` | **Bold** text in lessons |
| `italic` | *Italic* text in lessons |
| `code` | Inline `code` in lessons |
| `error` | Errors, wrong answers, destructive actions |
| `success` | Correct answers, connected states |
| `warning` | Warnings and partial states |

In Default, chat and settings share a black canvas. The settings navigation uses the card color, and floating menus use that color over a blurred backdrop. Hover, selected and pressed rows tint the surface beneath them. Keyboard focus uses a neutral ring. High contrast makes menu backgrounds opaque and uses the full contrast border for fields and dividers.

## Where custom themes live

Imported themes are saved as `<id>.json` in the `themes/` folder of the app data
directory (`data/themes/` in a development checkout, or under Electron `userData`
in the desktop app). The id is a slug of the name; a name that collides with an
existing theme gets a `-2`, `-3`… suffix. Preset ids are reserved.

Removing the active custom theme switches back to Default and keeps your overrides.
If the selected file is removed or becomes invalid outside the app, the UI falls
back to Default; the next appearance save also repairs the saved selection, so
font and other appearance edits remain available.
