// The Express app: login routes, the token guard, every route in ROUTES, the built client with a SPA fallback, errors.
import { existsSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import { ROUTES, type RouteId } from "@tsf/shared";
import type { Factory } from "../factory/factory.ts";
import { authenticate } from "./auth.ts";
import { ApiFault, errorMiddleware } from "./errors.ts";
import { imagesDir } from "../images/index.ts";
import { routes } from "./routes.ts";
import { StreamHub } from "./sse.ts";

export function createHttpApp(factory: Factory) {
  const hub = new StreamHub();
  const handlers = routes(factory, hub);
  const auth = authenticate(factory.config.token);
  const http = express();
  http.disable("x-powered-by");
  http.use(auth.identify);
  http.use(auth.routes);
  // A dropped image travels as a data URL: 8 MB of image is about 11 MB of base64.
  http.use("/v1/uploads", express.json({ limit: "12mb" }));
  http.use("/v1", express.json({ limit: "1mb" }));
  for (const id of Object.keys(ROUTES) as RouteId[]) {
    const route = ROUTES[id] as { method: string; path: string; open?: boolean };
    const method = route.method.toLowerCase() as "get" | "post" | "put" | "patch" | "delete";
    if (route.open) http[method](route.path, handlers[id]);
    else http[method](route.path, auth.guard, handlers[id]);
  }
  http.use("/v1", (req) => {
    throw new ApiFault("not_found", `No route ${req.method} ${req.originalUrl}`);
  });
  // Generated images. Open, like the fonts: pages render in sandboxed frames that carry no session. File names hold 64
  // random bits, and a missing file is a 404, never the app.
  http.use("/images", express.static(imagesDir(factory.config.paths.dataDir), { index: false, maxAge: "30d", immutable: true }));
  http.use("/images", (_req, res) => void res.status(404).end());
  const client = factory.config.clientDir;
  if (existsSync(join(client, "index.html"))) {
    http.use(
      express.static(client, {
        index: false,
        maxAge: "1h",
        setHeaders: (res, path) => {
          if (path.endsWith(".html")) res.setHeader("cache-control", "no-cache");
          // Pages render in sandboxed frames with an opaque origin; they load the factory's fonts cross-origin.
          if (path.endsWith(".woff2")) res.setHeader("access-control-allow-origin", "*");
        },
      }),
    );
    // `root` keeps the dotfile check to the relative path: the client lives under .tsf/, which send() would refuse.
    http.get(/.*/, (_req, res) => res.sendFile("index.html", { root: client, headers: { "cache-control": "no-cache" } }));
  } else {
    http.get("/", (_req, res) =>
      res.type("text/plain").send(`The client is not built yet. Run: just tsf build (or cd .tsf/apps/tsf-client && npm run build)\n`),
    );
  }
  http.use(errorMiddleware(factory.log));
  return { http, hub };
}
