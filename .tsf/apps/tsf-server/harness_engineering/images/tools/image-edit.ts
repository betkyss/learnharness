// image_edit: change existing images by a prompt with OpenRouter's Images API. The first image is the one to edit; the
// rest steer the result. Saves a new file and leaves the originals alone.
import { isAbsolute, join, resolve } from "node:path";
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { DEFAULT_IMAGE_MODEL, ImageError, generateImage, imagesDir } from "../../../src/images/index.ts";
import { BACKGROUND, QUALITY, savedText } from "./image-create.ts";

export function imageEditTool(deps: FactoryDeps) {
  /** A path the agent gave: a /images/<file> url from an earlier result, an absolute path, or a path in the workspace. */
  const locate = (image: string) => {
    if (image.startsWith("/images/")) return join(imagesDir(deps.config.paths.dataDir), image.slice("/images/".length));
    if (isAbsolute(image)) return image;
    return resolve(deps.agent().info().cwd, image);
  };
  return defineAppTool({
    name: "image_edit",
    description: `Edit images by a text prompt (default model ${DEFAULT_IMAGE_MODEL}): change, add or remove parts, restyle, extend. The first image is the one to edit; more images steer the result. Saves a new file and returns its path and page url. Each call costs real money.`,
    parameters: Type.Object({
      prompt: Type.String({ description: "What to change, and what to keep as it is." }),
      images: Type.Array(Type.String(), {
        description: "Image files: a /images/... url from an earlier result, an absolute path, or a path in your workspace. png, jpg, webp or gif.",
        minItems: 1,
      }),
      aspect_ratio: Type.Optional(Type.String({ description: '"auto" keeps the source shape; or "1:1", "16:9", "9:16".' })),
      quality: Type.Optional(StringEnum(QUALITY)),
      background: Type.Optional(StringEnum(BACKGROUND)),
      model: Type.Optional(Type.String({ description: `An OpenRouter image model id. Default ${DEFAULT_IMAGE_MODEL}.` })),
    }),
    enums: { quality: QUALITY, background: BACKGROUND },
    example: { prompt: "Make the background a clean white studio; keep the robot exactly as it is", images: ["/images/tiny-robot-1a2b3c4d5e6f7a8b.png"] },
    execute: async (args) => {
      if (deps.config.provider === "faux") return toolError("Image tools require OPENROUTER_API_KEY and a factory running in live mode.");
      try {
        const image = await generateImage(
          {
            prompt: args.prompt,
            references: args.images.map(locate),
            aspectRatio: args.aspect_ratio,
            quality: args.quality,
            background: args.background,
            model: args.model,
          },
          { apiKey: process.env.OPENROUTER_API_KEY, dir: imagesDir(deps.config.paths.dataDir) },
        );
        deps.log.info("tool.image_edit", { model: image.model, bytes: image.bytes, cost: image.cost, inputs: args.images.length });
        return toolText(savedText("Edited into", image), { path: image.path, url: image.url, cost: image.cost ?? null });
      } catch (error) {
        if (error instanceof ImageError) return toolError(error.message, ["Pass a file from an earlier result, or a path in your workspace."]);
        throw error;
      }
    },
  });
}
