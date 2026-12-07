// image_create: make an image from a prompt with OpenRouter's Images API. Saves it under .data/images/ and returns its
// path and the url pages load it from. Costs real money, so a call cut off by a restart is not run again.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { DEFAULT_IMAGE_MODEL, ImageError, generateImage, imagesDir, type SavedImage } from "../../../src/images/index.ts";

export const QUALITY = ["auto", "low", "medium", "high"] as const;
export const BACKGROUND = ["auto", "transparent", "opaque"] as const;

/** What the model reads back after a create or an edit. */
export function savedText(verb: string, image: SavedImage): string {
  const cost = image.cost === undefined ? "" : `, $${image.cost.toFixed(3)}`;
  return `${verb} ${image.path} (${image.mediaType}, ${Math.round(image.bytes / 1024)} KB${cost}). In a page: <img src="${image.url}" alt="...">`;
}

export function imageCreateTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "image_create",
    description: `Generate an image from a text prompt (default model ${DEFAULT_IMAGE_MODEL}). Saves the file and returns its path and the url a page shows it with. Each call costs real money.`,
    parameters: Type.Object({
      prompt: Type.String({ description: "Subject, style, composition, lighting, and any exact text in quotes." }),
      aspect_ratio: Type.Optional(Type.String({ description: '"1:1" (default), "16:9", "9:16", "4:3" or "auto".' })),
      size: Type.Optional(Type.String({ description: '"1K", "2K", "4K", or pixels like "1536x1024".' })),
      quality: Type.Optional(StringEnum(QUALITY, { description: "Higher costs more and takes longer. Default auto." })),
      background: Type.Optional(StringEnum(BACKGROUND, { description: "transparent for logos, icons and cutouts." })),
      model: Type.Optional(Type.String({ description: `An OpenRouter image model id. Default ${DEFAULT_IMAGE_MODEL}.` })),
    }),
    enums: { quality: QUALITY, background: BACKGROUND },
    example: { prompt: "A tiny robot assembling a factory out of building blocks, soft studio light, isometric", aspect_ratio: "16:9" },
    execute: async (args) => {
      if (deps.config.provider === "faux") return toolError("Image tools require OPENROUTER_API_KEY and a factory running in live mode.");
      try {
        const image = await generateImage(
          { prompt: args.prompt, aspectRatio: args.aspect_ratio, size: args.size, quality: args.quality, background: args.background, model: args.model },
          { apiKey: process.env.OPENROUTER_API_KEY, dir: imagesDir(deps.config.paths.dataDir) },
        );
        deps.log.info("tool.image_create", { model: image.model, bytes: image.bytes, cost: image.cost });
        return toolText(savedText("Created", image), { path: image.path, url: image.url, cost: image.cost ?? null });
      } catch (error) {
        if (error instanceof ImageError) return toolError(error.message);
        throw error;
      }
    },
  });
}
