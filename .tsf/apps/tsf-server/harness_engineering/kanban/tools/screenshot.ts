// kanban_screenshot: capture a Playwright Chromium screenshot of a local dev server URL into .data/images/ and
// optionally attach it directly as a proof on a Kanban ticket. Optional `steps` (click/fill/press/hover/select/wait)
// reach states that only exist after interaction. Non-2xx responses fail; frames identical to an existing proof on the
// ticket produce a warning.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { imagesDir, saveUpload } from "../../../src/images/index.ts";

export const STEP_TYPES = ["click", "fill", "press", "hover", "select", "wait_for", "wait_ms"] as const;
export type StepType = (typeof STEP_TYPES)[number];
export interface ScreenshotStep {
  type: StepType;
  selector?: string;
  value?: string;
  ms?: number;
}

const STEP_TIMEOUT = 15_000;

function findChromiumExecutable(): string | undefined {
  const envPath = process.env.LH_TEST_CHROME || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envPath && existsSync(envPath)) return envPath;

  const cacheDir = join(homedir(), "Library", "Caches", "ms-playwright");
  if (existsSync(cacheDir)) {
    const dirs = readdirSync(cacheDir)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const dir of dirs) {
      const candidates = [
        join(cacheDir, dir, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        join(cacheDir, dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
        join(cacheDir, dir, "chrome-linux", "chrome"),
      ];
      for (const c of candidates) if (existsSync(c)) return c;
    }
  }

  for (const sys of [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ]) {
    if (existsSync(sys)) return sys;
  }
  return undefined;
}

function assertLocalUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid URL "${raw}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// or https:// localhost URLs are allowed.");
  }
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname)) {
    throw new Error(`Refusing to screenshot non-local host "${parsed.hostname}". Start a local dev server on 127.0.0.1.`);
  }
  return parsed;
}

/** Validate steps up front so a bad step fails before launching Chromium. Returns an error message or undefined. */
export function validateSteps(steps: ScreenshotStep[] | undefined): string | undefined {
  for (const [i, s] of (steps ?? []).entries()) {
    const n = `step ${i + 1} (${s.type})`;
    if (s.type === "wait_ms") {
      if (typeof s.ms !== "number" || s.ms < 0 || s.ms > STEP_TIMEOUT) return `${n} needs ms between 0 and ${STEP_TIMEOUT}.`;
      continue;
    }
    if (s.type !== "press" && !s.selector?.trim()) return `${n} needs selector.`;
    if ((s.type === "fill" || s.type === "select" || s.type === "press") && typeof s.value !== "string") return `${n} needs value.`;
  }
  return undefined;
}

export const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Warning text when `bytes` is byte-identical to a proof already on the ticket, else undefined. */
export function duplicateProofWarning(deps: FactoryDeps, ticketId: string, bytes: Buffer): string | undefined {
  const ticket = deps.tickets.get(ticketId);
  if (!ticket) return undefined;
  const hash = sha256(bytes);
  const dir = imagesDir(deps.config.paths.dataDir);
  const same = ticket.proofs.filter((p) => {
    try {
      return sha256(readFileSync(join(dir, p.file))) === hash;
    } catch {
      return false;
    }
  });
  if (!same.length) return undefined;
  return `WARNING: this frame is byte-identical to existing proof(s) ${same.map((p) => `${p.id} (${p.file}${p.caption ? `, "${p.caption}"` : ""})`).join(", ")}. The UI state you meant to prove was probably not reached — check the URL/steps, open the image, and delete_proof the bad one.`;
}

interface PwPage {
  goto(u: string, o: { waitUntil: string; timeout: number }): Promise<{ status(): number } | null>;
  waitForSelector(s: string, o: { timeout: number }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  click(s: string, o: { timeout: number }): Promise<void>;
  fill(s: string, v: string, o: { timeout: number }): Promise<void>;
  hover(s: string, o: { timeout: number }): Promise<void>;
  selectOption(s: string, v: string, o: { timeout: number }): Promise<unknown>;
  press(s: string, key: string, o: { timeout: number }): Promise<void>;
  keyboard: { press(key: string): Promise<void> };
  screenshot(o: { fullPage: boolean; type: "png" }): Promise<Buffer>;
}

async function runStep(page: PwPage, s: ScreenshotStep): Promise<void> {
  const o = { timeout: STEP_TIMEOUT };
  switch (s.type) {
    case "click":
      return page.click(s.selector!, o);
    case "fill":
      return page.fill(s.selector!, s.value!, o);
    case "hover":
      return page.hover(s.selector!, o);
    case "select":
      await page.selectOption(s.selector!, s.value!, o);
      return;
    case "press":
      return s.selector ? page.press(s.selector, s.value!, o) : page.keyboard.press(s.value!);
    case "wait_for":
      await page.waitForSelector(s.selector!, o);
      return;
    case "wait_ms":
      return page.waitForTimeout(s.ms!);
  }
}

export function screenshotTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "kanban_screenshot",
    description:
      "Capture a headless Chromium screenshot of a local URL (e.g. http://127.0.0.1:3010) with Playwright, save it to .data/images/, and optionally attach it as a proof on a ticket. Use `steps` (click, fill, press, hover, select, wait_for, wait_ms) to open dialogs, dropdowns or forms before capturing. Fails on non-2xx HTTP status; warns when the frame duplicates an existing proof on the ticket.",
    parameters: Type.Object({
      url: Type.String({ description: "Local URL on 127.0.0.1 or localhost to open." }),
      ticket_id: Type.Optional(Type.String({ description: "If given, attach the screenshot directly as a proof on this ticket." })),
      caption: Type.Optional(Type.String({ description: "Short proof caption describing exactly what the frame shows." })),
      selector: Type.Optional(Type.String({ description: "Optional CSS selector to wait for after load, before steps." })),
      steps: Type.Optional(
        Type.Array(
          Type.Object({
            type: StringEnum(STEP_TYPES, { description: "Interaction to perform." }),
            selector: Type.Optional(Type.String({ description: "Playwright selector (CSS, text=..., role=...). Optional for press (then keyboard)." })),
            value: Type.Optional(Type.String({ description: "fill: text; select: option value; press: key like Enter or Escape." })),
            ms: Type.Optional(Type.Integer({ minimum: 0, maximum: STEP_TIMEOUT, description: "wait_ms: delay." })),
          }),
          { maxItems: 30, description: "Interactions run in order after load and before capture." },
        ),
      ),
      allow_status: Type.Optional(Type.Array(Type.Integer(), { description: "Non-2xx statuses to accept anyway (e.g. [404] when proving a 404 page)." })),
      width: Type.Optional(Type.Integer({ minimum: 320, maximum: 2560, description: "Viewport width (default 1440)." })),
      height: Type.Optional(Type.Integer({ minimum: 320, maximum: 2000, description: "Viewport height (default 900)." })),
      full_page: Type.Optional(Type.Boolean({ description: "Capture the full scrollable page (default false)." })),
      wait_ms: Type.Optional(Type.Integer({ minimum: 0, maximum: 15_000, description: "Extra settle delay in ms before capture (default 400)." })),
    }),
    enums: { "steps.type": STEP_TYPES },
    example: {
      url: "http://127.0.0.1:3010",
      ticket_id: "add-new-api",
      caption: "Settings dialog lists CodeKey provider",
      steps: [
        { type: "click", selector: "text=Settings" },
        { type: "wait_for", selector: "role=dialog" },
      ],
    },
    execute: async (args) => {
      let browser: { close(): Promise<void> } | undefined;
      try {
        const url = assertLocalUrl(args.url);
        if (args.ticket_id && !deps.tickets.get(args.ticket_id)) {
          return toolError(`No ticket "${args.ticket_id}".`);
        }
        const steps = (args.steps ?? []) as ScreenshotStep[];
        const stepError = validateSteps(steps);
        if (stepError) return toolError(stepError);

        const executablePath = findChromiumExecutable();
        const { chromium } = await import("playwright-core");
        browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
        const page = (await (browser as unknown as {
          newPage(opts: { viewport: { width: number; height: number } }): Promise<PwPage>;
        }).newPage({ viewport: { width: args.width ?? 1440, height: args.height ?? 900 } })) as PwPage;

        const response = await page.goto(url.toString(), { waitUntil: "networkidle", timeout: 30_000 });
        const status = response?.status();
        if (status !== undefined && (status < 200 || status > 299) && !(args.allow_status ?? []).includes(status)) {
          return toolError(
            `${url.toString()} answered HTTP ${status}; no screenshot saved. Check the route exists in this worktree's dev server (pages may have moved into dialogs — open them with steps), or pass allow_status if this status is what you mean to prove.`,
          );
        }
        if (args.selector) await page.waitForSelector(args.selector, { timeout: STEP_TIMEOUT });
        for (const [i, s] of steps.entries()) {
          try {
            await runStep(page, s);
          } catch (err) {
            return toolError(`Step ${i + 1} (${s.type}${s.selector ? ` ${s.selector}` : ""}) failed: ${(err as Error).message.split("\n")[0]}. No screenshot saved.`);
          }
        }
        if ((args.wait_ms ?? 400) > 0) await page.waitForTimeout(args.wait_ms ?? 400);
        const png = await page.screenshot({ fullPage: args.full_page === true, type: "png" });
        const warning = args.ticket_id ? duplicateProofWarning(deps, args.ticket_id, png) : undefined;
        const saved = saveUpload(imagesDir(deps.config.paths.dataDir), png, "proof");
        if (args.ticket_id) {
          deps.tickets.addProof(args.ticket_id, { file: saved.file, caption: args.caption || url.pathname }, "agent");
        }
        return toolText(
          [
            `Saved screenshot ${saved.file} (/images/${saved.file}, HTTP ${status ?? "?"})${args.ticket_id ? ` and attached as proof to ${args.ticket_id}` : ""}.`,
            warning,
          ]
            .filter(Boolean)
            .join("\n"),
        );
      } catch (err) {
        return toolError(`Screenshot failed: ${(err as Error).message}`);
      } finally {
        await browser?.close().catch(() => {});
      }
    },
  });
}
