// The Empty Factory's UI tests: a throwaway factory on the faux model (free) with its own port, data dir, default
// settings, token and codebase root, then every check in checks/ in a real browser. Template only: specialize deletes
// this folder (see README.md).
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const here = import.meta.dirname;
const tsfDir = resolve(here, "../../../..");
const serverDir = join(tsfDir, "apps", "tsf-server");

/** Playwright from the project, else a global install. */
async function findChromium() {
  const tries = ["playwright", "playwright-core", join(serverDir, "node_modules/playwright-core/index.mjs")];
  try {
    const root = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    tries.push(`${root}/playwright/index.mjs`, `${root}/playwright-core/index.mjs`, `${root}/@playwright/cli/node_modules/playwright-core/index.mjs`);
  } catch {}
  for (const spec of tries) {
    try {
      const m = await import(spec.startsWith("/") ? pathToFileURL(spec).href : spec);
      const chromium = m.chromium ?? m.default?.chromium;
      if (chromium) return chromium;
    } catch {}
  }
  return undefined;
}

const freePort = () =>
  new Promise((done, fail) => {
    const s = createServer().once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

const chromium = await findChromium();
if (!chromium) {
  console.error("The UI tests need Playwright with Chromium: npm i -g playwright && npx playwright install chromium");
  process.exit(1);
}

const tmp = mkdtempSync(join(tmpdir(), "tsf-ui-"));
const settingsFile = join(tmp, "settings.json");
writeFileSync(settingsFile, "{}\n");
mkdirSync(join(tmp, "root"));
const port = await freePort();
const token = `ui-${randomBytes(12).toString("hex")}`;
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/main.ts"], {
  cwd: serverDir,
  env: {
    ...process.env,
    TSF_SETTINGS: settingsFile,
    TSF_DATA_DIR: join(tmp, "data"),
    TSF_ROOT: join(tmp, "root"),
    TSF_PORT: String(port),
    TSF_TOKEN: token,
    TSF_PROVIDER: "faux",
    TSF_MOCK_NOUL: "0.91",
    TSF_ENV_FILE: "none",
    TSF_OPEN: "off",
  },
  stdio: ["ignore", "ignore", "pipe"],
});
let serverErr = "";
server.stderr.on("data", (d) => (serverErr += d));

const api = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${path} answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.status === 204 ? undefined : r.json();
};

let browser;
let failed = 0;
try {
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/v1/health`).then((r) => r.ok, () => false)) break;
    if (i > 80 || server.exitCode !== null) throw new Error(`The throwaway factory did not start.\n${serverErr.slice(-800)}`);
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = await chromium.launch({ executablePath: process.env.LH_TEST_CHROME || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  const contexts = [];
  const t = {
    base,
    api,
    root: join(tmp, "root"),
    /** A signed-in page in a fresh context, so localStorage starts empty. */
    async open(viewport = { width: 1440, height: 900 }) {
      const context = await browser.newContext({ viewport });
      contexts.push(context);
      const page = await context.newPage();
      await page.goto(`${base}/auth?token=${token}`, { waitUntil: "load" });
      await page.waitForSelector(".agent-head", { timeout: 15_000 });
      await page.waitForTimeout(400);
      return page;
    },
    /** Message the agent and wait for its answer. */
    send: (content) => api("POST", "/v1/agent/messages", { content, waitMs: 30_000 }),
  };
  const only = process.env.TSF_UI_ONLY;
  const files = readdirSync(join(here, "checks")).filter((f) => f.endsWith(".mjs") && (!only || f.includes(only))).sort();
  for (const file of files) {
    const check = await import(pathToFileURL(join(here, "checks", file)).href);
    const started = Date.now();
    let fails;
    try {
      fails = await check.run(t);
    } catch (error) {
      fails = [String(error?.message ?? error).split("\n")[0].replaceAll(token, "<token>")];
    }
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    if (fails.length) {
      failed++;
      const shot = join(tmp, `${file.replace(/\.mjs$/, "")}.png`);
      const pages = contexts.at(-1)?.pages() ?? [];
      if (pages.length) await pages.at(-1).screenshot({ path: shot }).catch(() => {});
      console.log(`FAIL ${check.name} (${secs}s)`);
      for (const f of [...new Set(fails)].slice(0, 8)) console.log(`     ${f}`);
      if (pages.length) console.log(`     screenshot: ${shot}`);
    } else console.log(`ok   ${check.name} (${secs}s)`);
    for (const c of contexts.splice(0)) await c.close().catch(() => {});
  }
  console.log(failed ? `${failed} of ${files.length} UI checks failed` : `${files.length} UI checks passed`);
} catch (error) {
  failed++;
  console.error(String(error?.message ?? error).replaceAll(token, "<token>"));
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  // Keep the data and screenshots when something failed.
  if (!failed) rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
