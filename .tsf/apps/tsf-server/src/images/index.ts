// Image generation and editing through OpenRouter's Images API (POST /api/v1/images). Results land in .data/images/
// and the server serves them at /images/<file>, so pages can show them. The default model is GPT Image 2.5 Sunburst:
// #1 on the Artificial Analysis text-to-image and image-editing leaderboards as of October 2026.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { slug } from "@tsf/shared";

/** Where images are saved: .data/images/. */
export const imagesDir = (dataDir: string) => join(dataDir, "images");

export const DEFAULT_IMAGE_MODEL = "openai/gpt-image-2.5-sunburst";
/** The best image model that runs under an OpenRouter Zero Data Retention policy (#5 on Artificial Analysis, Oct 2026). */
export const ZDR_FALLBACK = "microsoft/mai-image-2.6";
const URL = "https://openrouter.ai/api/v1/images";
const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg" };

/** Most an attached image may weigh. */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
/** A saved image's file name: what a message's images list takes, and nothing that could leave the folder. */
export const IMAGE_FILE = /^[a-z0-9][a-z0-9-]*\.(png|jpg|webp|gif)$/;

/** The extension for an image, from its first bytes. */
function sniff(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpg";
  if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return "webp";
  if (bytes.subarray(0, 3).toString() === "GIF") return "gif";
  return undefined;
}

/** Save an uploaded image (png, jpg, webp or gif, checked by its bytes) in `dir` under a random name. */
export function saveUpload(dir: string, bytes: Buffer, prefix: string): { file: string; path: string } {
  if (!bytes.length) throw new ImageError("The image is empty.");
  if (bytes.length > MAX_UPLOAD_BYTES) throw new ImageError(`Images can be at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  const ext = sniff(bytes);
  if (!ext) throw new ImageError("Only png, jpg, webp and gif images can be attached.");
  mkdirSync(dir, { recursive: true });
  const file = `${prefix}-${randomBytes(8).toString("hex")}.${ext}`;
  writeFileSync(join(dir, file), bytes);
  return { file, path: join(dir, file) };
}

export class ImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageError";
  }
}

export interface ImageRequest {
  prompt: string;
  model?: string;
  /** "1K", "2K", "4K" or pixels like "1536x1024". */
  size?: string;
  /** "1:1", "16:9", "9:16" or "auto". */
  aspectRatio?: string;
  quality?: "auto" | "low" | "medium" | "high";
  background?: "auto" | "transparent" | "opaque";
  /** Images to edit or follow, as files on disk. */
  references?: string[];
}

export interface SavedImage {
  /** Absolute path on disk. */
  path: string;
  /** Where pages load it: /images/<file>. */
  url: string;
  mediaType: string;
  bytes: number;
  model: string;
  cost?: number;
}

/** A file on disk as a data URL, for input_references. */
function dataUrl(file: string): string {
  const type = TYPES[extname(file).toLowerCase()];
  if (!type) throw new ImageError(`${file} is not a png, jpg, webp or gif.`);
  let data: Buffer;
  try {
    data = readFileSync(file);
  } catch {
    throw new ImageError(`Cannot read ${file}.`);
  }
  return `data:${type};base64,${data.toString("base64")}`;
}

export async function generateImage(req: ImageRequest, opts: { apiKey?: string; dir: string; signal?: AbortSignal }): Promise<SavedImage> {
  if (!opts.apiKey?.trim()) throw new ImageError("OPENROUTER_API_KEY is not set. Add it to the codebase root .env and restart the factory.");
  const model = req.model?.trim() || DEFAULT_IMAGE_MODEL;
  const body = {
    model,
    prompt: req.prompt,
    n: 1,
    ...(req.size ? { size: req.size } : {}),
    ...(req.aspectRatio ? { aspect_ratio: req.aspectRatio } : {}),
    ...(req.quality ? { quality: req.quality } : {}),
    ...(req.background ? { background: req.background } : {}),
    ...(req.references?.length ? { input_references: req.references.map((f) => ({ type: "image_url", image_url: { url: dataUrl(f) } })) } : {}),
  };
  const res = await fetch(URL, {
    method: "POST",
    headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json", "x-title": "Tiny Software Factory" },
    body: JSON.stringify(body),
    signal: opts.signal ?? AbortSignal.timeout(300_000),
  });
  const text = await res.text();
  if (!res.ok && /ZDR/.test(text))
    throw new ImageError(
      `The OpenRouter account's Zero Data Retention setting blocks ${model}. The engineer can allow it at https://openrouter.ai/settings/privacy, or pass model "${ZDR_FALLBACK}", which works under ZDR.`,
    );
  if (!res.ok) throw new ImageError(`OpenRouter answered HTTP ${res.status}: ${text.slice(0, 400)}`);
  const json = JSON.parse(text) as { data?: { b64_json?: string; media_type?: string }[]; usage?: { cost?: number } };
  const image = json.data?.[0];
  if (!image?.b64_json) throw new ImageError(`OpenRouter returned no image: ${text.slice(0, 400)}`);
  const mediaType = image.media_type || "image/png";
  const bytes = Buffer.from(image.b64_json, "base64");
  mkdirSync(opts.dir, { recursive: true });
  const file = `${slug(req.prompt).slice(0, 40) || "image"}-${randomBytes(8).toString("hex")}.${EXTENSIONS[mediaType] ?? "png"}`;
  const path = join(opts.dir, file);
  writeFileSync(path, bytes);
  return { path, url: `/images/${file}`, mediaType, bytes: bytes.length, model, cost: json.usage?.cost };
}
