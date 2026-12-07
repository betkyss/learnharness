// kanban_screenshot: capture a Playwright Chromium screenshot of a local dev server URL into .data/images/ and
// optionally attach it directly as a proof on a Kanban ticket.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { imagesDir, saveUpload } from "../../../src/images/index.ts";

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
  if (!["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)) {
    throw new Error(`Refusing to screenshot non-local host "${parsed.hostname}". Start a local dev server on 127.0.0.1.`);
  }
  return parsed;
}

export function screenshotTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "kanban_screenshot",
    description:
      "Capture a headless Chromium screenshot of a local URL (e.g. http://127.0.0.1:3010) with Playwright, save it to .data/images/, and optionally attach it directly as a proof on a ticket.",
    parameters: Type.Object({
      url: Type.String({ description: "Local URL on 127.0.0.1 or localhost to open." }),
      ticket_id: Type.Optional(Type.String({ description: "If given, attach the screenshot directly as a proof on this ticket." })),
      caption: Type.Optional(Type.String({ description: "Short proof caption describing what is verified." })),
      selector: Type.Optional(Type.String({ description: "Optional CSS selector to wait for before capturing." })),
      width: Type.Optional(Type.Integer({ minimum: 320, maximum: 2560, description: "Viewport width (default 1440)." })),
      height: Type.Optional(Type.Integer({ minimum: 320, maximum: 2000, description: "Viewport height (default 900)." })),
      full_page: Type.Optional(Type.Boolean({ description: "Capture the full scrollable page (default false)." })),
      wait_ms: Type.Optional(Type.Integer({ minimum: 0, maximum: 15_000, description: "Extra settle delay in ms after load (default 400)." })),
    }),
    example: { url: "http://127.0.0.1:3010", ticket_id: "fix-mobile-scroll", caption: "Desktop session view after fix", width: 1440, height: 900 },
    execute: async (args) => {
      let browser: { close(): Promise<void> } | undefined;
      try {
        const url = assertLocalUrl(args.url);
        if (args.ticket_id && !deps.tickets.get(args.ticket_id)) {
          return toolError(`No ticket "${args.ticket_id}".`);
        }
        const executablePath = findChromiumExecutable();
        const { chromium } = await import("playwright-core");
        browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
        const page = await (browser as unknown as {
          newPage(opts: { viewport: { width: number; height: number } }): Promise<{
            goto(u: string, o: { waitUntil: string; timeout: number }): Promise<void>;
            waitForSelector(s: string, o: { timeout: number }): Promise<void>;
            waitForTimeout(ms: number): Promise<void>;
            screenshot(o: { fullPage: boolean; type: "png" }): Promise<Buffer>;
          }>;
        }).newPage({ viewport: { width: args.width ?? 1440, height: args.height ?? 900 } });

        await page.goto(url.toString(), { waitUntil: "networkidle", timeout: 30_000 });
        if (args.selector) await page.waitForSelector(args.selector, { timeout: 15_000 });
        if ((args.wait_ms ?? 400) > 0) await page.waitForTimeout(args.wait_ms ?? 400);
        const png = await page.screenshot({ fullPage: args.full_page === true, type: "png" });
        const saved = saveUpload(imagesDir(deps.config.paths.dataDir), png, "proof");
        if (args.ticket_id) {
          deps.tickets.addProof(args.ticket_id, { file: saved.file, caption: args.caption || url.pathname }, "agent");
        }
        return toolText(
          `Saved screenshot ${saved.file} (/images/${saved.file})${args.ticket_id ? ` and attached as proof to ${args.ticket_id}` : ""}.`,
        );
      } catch (err) {
        return toolError(`Screenshot failed: ${(err as Error).message}`);
      } finally {
        await browser?.close().catch(() => {});
      }
    },
  });
}
