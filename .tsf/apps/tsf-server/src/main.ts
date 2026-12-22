// tsf-server: load the root .env, open the team (the team settings, team.sqlite, then every member's factory: settings,
// agent, cron, pages, traces), then serve the API and the client on one port.   node src/main.ts   (TSF_PORT, TSF_HOST,
// TSF_PROVIDER=faux)
import { createServer } from "node:http";
import { loadConfig } from "./config.ts";
import { openTeam } from "./team/team.ts";
import { createHttpApp } from "./http/app.ts";
import { createLogger } from "./log.ts";

const log = createLogger();
process.on("unhandledRejection", (error) => log.error("process.unhandled_rejection", { error: String((error as Error)?.stack ?? error) }));
process.on("uncaughtException", (error) => log.error("process.uncaught_exception", { error: String(error?.stack ?? error) }));

const config = loadConfig();
for (const warning of config.warnings) log.warn("config.warning", { warning });
// Reserve the address before opening any member files, provider or integration.
const server = createServer();
const starting = (_req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => {
  res.statusCode = 503;
  res.end();
};
server.on("request", starting);
server.listen(config.port, config.host);
await new Promise<void>((resolve) => {
  server.once("listening", resolve);
  // A taken port: exit, so the process does not hold the data dir without serving.
  server.once("error", (error) => {
    log.error("server.listen_failed", { port: config.port, error: String(error) });
    console.error(`\n  Cannot listen on ${config.host}:${config.port}: ${(error as NodeJS.ErrnoException).code ?? error}\n`);
    process.exit(1);
  });
});
const team = await openTeam(config, log, { defer: true }).catch(error => { server.close(); throw error; });
const { http, hub } = createHttpApp(team);
server.off("request", starting);
server.on("request", http);
team.activate();
server.keepAliveTimeout = 65_000;
const url = `http://${config.host === "0.0.0.0" ? "localhost" : config.host}:${config.port}`;
log.info("server.listening", { url, provider: config.provider, envFiles: config.envFiles });
console.log(`\n  ${team.settings.get().name}, a small agent team of ${team.members().length}, is running at ${url}\n  Open it with: just tsf open\n`);

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info("server.stopping", { signal, streams: hub.size });
  hub.closeAll();
  server.closeIdleConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await team.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
