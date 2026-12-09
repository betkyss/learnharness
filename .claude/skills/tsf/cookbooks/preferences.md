# User preferences: agents that learn

## Purpose

A user preference is something the engineer wants more of or less of, in words, with a weight: +1x to +3x for, -1x to -3x against. It is the factory's data flywheel. Every thumb in a page, every correction in the chat and every line in Settings > Preferences (`L`) becomes a preference, and the agent works from them, so each signal makes the next result closer to what the engineer wants. Memory proper comes later; this is its first, smallest form.

## Where preferences come from

| Source | How | Stored as |
|---|---|---|
| Rating | A thumb on anything with `data-rate="<what it is>"` in a page. Pressing again stacks 2x and 3x; a fourth press clears it; the other thumb flips it | source `rating`, one per page and rated text |
| Agent | `create_user_preference` when the engineer says they like or dislike something, or corrects the same thing twice | source `agent` |
| You | Settings > Preferences, `tsf prefs add --text "..." --weight 2`, `POST /v1/preferences` | source `user` |

## Eager and lazy, and when they load

- **Eager** (the default): always in the agent's context, under "User preferences".
- **Lazy**: only its condition shows ("pref-7: when building charts"); the agent reads it with `read_user_preferences` when the condition applies.

Preferences load into a context when it starts, not on every change: when the server boots, when a new context starts and when a compaction lands, or when someone asks (`read_user_preferences` with `load`, Settings > Preferences > Load into context now, `tsf prefs load`). The system prompt stays steady while a context runs; a preference saved mid-context reaches the agent through the tool result that saved it, and loads properly at the next context.

## Make pages rateable

The pages prompt teaches the agent to put `data-rate` on every chart, card, insight and section the engineer might react to. Describe the thing, not its numbers, so the preference reads as advice: `data-rate="Signups by channel as a stacked bar chart"`, not `data-rate="Signups: 412"`. A job that writes pages can read `job.preferences()` and put them in its prompts.

## Commands

```bash
tsf prefs                                            # every preference, and which are in the agent's context
tsf prefs add --text "Lead every report with the one number that moved most" --weight 3
tsf prefs add --text "Explain charts in one line" --weight 1 --lazy --when "when building charts"
tsf prefs update pref-3 --weight -2
tsf prefs rm pref-3
tsf prefs load                                       # load eager preferences into the agent's context now
```

The agent: `create_user_preference`, `read_user_preferences`, `update_user_preference`, `delete_user_preference`.

## Verify

```bash
tsf prefs                          # the new preference, "next context"
tsf prefs load && tsf prompt --rendered | grep -A3 "User preferences"
```
