# Images

Both image tools use `OPENROUTER_API_KEY`, including when the agent runs on a subscription. Add the key to the codebase root `.env` and restart, or run `tsf extensions off images` to disable the tools. New factories enable images by default.

## Purpose

The agent generates and edits images with `image_create` and `image_edit` (the `images` extension) through OpenRouter's Images API (`POST /api/v1/images`). Pages show the results, and the files are there for the codebase too.

## How it works

| Piece | Where |
|---|---|
| Default model | `DEFAULT_IMAGE_MODEL` in `.tsf/apps/tsf-server/src/images/index.ts`: `openai/gpt-image-2.5-sunburst`, #1 on Artificial Analysis text-to-image and image editing (October 2026). A call can pass `model` to use any other OpenRouter image model. |
| Tools | `harness_engineering/images/tools/image-create.ts` and `image-edit.ts`; the prompt section is `harness_engineering/images/prompt.md` |
| Files | `.tsf/apps/tsf-server/.data/images/<prompt-slug>-<16 hex>.<ext>`, served open at `/images/<file>` (64 random bits in each name) |
| In a page | `<img src="/images/<file>" alt="...">`, using the url the tool returned; the page kit makes it absolute inside the sandboxed frame |
| Edits | `images` lists files: `/images/...` urls from earlier results, absolute paths, or paths in the workspace. The first is the one to edit; the rest steer the result. A new file is saved and the originals stay. |

The tools refuse on the faux model, and a call cut off by a restart is not run again: each one costs money.

## Cost

Measured with Sunburst at `quality: "low"`: $0.006 to create, $0.015 to edit, 15 to 20 seconds each. Default and `high` quality cost more and take longer. The cost is in the tool result and the server log (`tool.image_create`, `tool.image_edit`), not in traces spend. Say so when a cron prompt would make images on a schedule.

## Change the default model

1. List the candidates: `curl -s "https://openrouter.ai/api/v1/models?output_modalities=image"`. The plain `/models` list leaves image-only models out.
2. Change `DEFAULT_IMAGE_MODEL`, then `just tsf test all` and `just tsf restart`.
3. Prove one call: `tsf send "Make a 1:1 image of a lighthouse at dusk with image_create at low quality and show it in a page" --wait 300`, then look at the page.

## Find models

- Leaderboards: [Artificial Analysis text to image](https://artificialanalysis.ai/image/leaderboard/text-to-image), and the image editing board beside it.
- Per-model parameters and providers: `https://openrouter.ai/api/v1/models/<author>/<slug>/endpoints`.
