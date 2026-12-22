// Temporary launchd entry point for the original LearnHarness TSF-2 server only.
// Run from its apps/tsf-server directory. A local marker latches the pause until restart.
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const src = join(process.cwd(), "src");
if (!existsSync(join(src, "factory/factory.ts")) || existsSync(join(src, "team/team.ts")))
  throw new Error("Run from the original TSF-2 apps/tsf-server directory.");
const legacy = file => import(pathToFileURL(join(src, file)).href);
const { loadConfig } = await legacy("config.ts");
const { createLogger } = await legacy("log.ts");
const { openFactory } = await legacy("factory/factory.ts");
const { createHttpApp } = await legacy("http/app.ts");
const config = loadConfig();
const marker = join(config.paths.dataDir, "pause-for-migration");
const server = createServer();
const unavailable = (_req, res) => {
  res.writeHead(503, { "content-type": "application/json" });
  res.end('{"error":"migration paused"}');
};
server.on("request", unavailable);
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(config.port, config.host, resolve);
});
// If KeepAlive relaunches us during maintenance, don't open the databases or recover work.
if (existsSync(marker)) {
  console.log("TSF-2 paused before opening storage");
} else {
  const factory = await openFactory(config, createLogger());
  const { http, hub } = createHttpApp(factory);
  let paused = false;
  function checkPause() {
    if (!paused && existsSync(marker)) {
      paused = true;
      factory.cron.setGate(() => "migration paused");
      factory.cron.stop();
      factory.deploy.stop();
      factory.telegram.stop();
      console.log("TSF-2 intake paused, check outstanding work before shutdown");
    }
    // A tick in flight can re-arm the old scheduler in its finally block.
    if (paused) factory.cron.stop();
    return paused;
  }
  checkPause();
  const timer = setInterval(checkPause, 250);
  server.off("request", unavailable);
  server.on("request", (req, res) => {
    if (checkPause()) {
      res.setHeader("x-tsf-migration", "paused");
      const path = req.url.split("?")[0];
      if (req.method !== "GET" || !/^\/v1\/(health|state|stream|tickets|job-runs|cron|subagents|deploy\/status)$/.test(path))
        return unavailable(req, res);
    }
    http(req, res);
  });
  let closing = false;
  async function shutdown() {
    if (closing) return;
    closing = true;
    clearInterval(timer);
    hub.closeAll();
    await new Promise(resolve => server.close(resolve));
    await factory.close();
    process.exit(0);
  }
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
