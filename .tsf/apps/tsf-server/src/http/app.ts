// The Express app: login routes, the token guard, the team's routes, every member's routes under /m/<id> (the Lead's
// also unprefixed, so Level 2 scripts keep working), the team-wide images, the built client with a SPA fallback, errors.
import { existsSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import { LEARNING_JOB, ROUTES, TEAM_ROUTES, isTeamRoute, memberBase, type RouteId } from "@tsf/shared";
import type { Team } from "../team/team.ts";
import { authenticate } from "./auth.ts";
import { ApiFault, errorMiddleware } from "./errors.ts";
import { imagesDir } from "../images/index.ts";
import { routes, teamRoutes, type MemberRouteId } from "./routes.ts";
import { StreamHub } from "./sse.ts";

type Method = "get" | "post" | "put" | "patch" | "delete";

export function createHttpApp(team: Team) {
  const hub = new StreamHub();
  const auth = authenticate(team.config.token);
  const http = express();
  http.disable("x-powered-by");
  http.use(auth.identify);
  http.use(auth.routes);
  // A dropped image travels as a data URL: 8 MB of image is about 11 MB of base64.
  http.use(["/v1/uploads", "/m/:member/v1/uploads"], express.json({ limit: "12mb" }));
  http.use(["/v1", "/m/:member/v1"], express.json({ limit: "1mb" }));

  const learn = team.member("developer") && team.member("analyst");
  http.use((req, _res, next) => {
    const mode = team.config.mode;
    if (mode === "verify" || mode === "connect") {
      const connection = mode === "connect" && /^\/m\/(lead|developer|analyst)\/v1\/auth\//.test(req.path);
      if ((!connection && !["GET", "HEAD"].includes(req.method)) || req.query.probe !== undefined)
        throw new ApiFault("unavailable", "Migration paused.");
    }
    next();
  });

  // The team's routes first: /v1/team never falls through to the Lead.
  const team_ = teamRoutes(team, hub);
  for (const id of TEAM_ROUTES) {
    const route = ROUTES[id];
    http[route.method.toLowerCase() as Method](route.path, auth.guard, team_[id]);
  }

  // One router per member, with every member route. The open ones (health) need no token.
  const routers = new Map<string, express.Router>();
  for (const factory of team.members()) {
    const router = express.Router();
    const handlers = routes(factory, hub);
    for (const id of Object.keys(ROUTES) as RouteId[]) {
      if (isTeamRoute(id)) continue;
      const route = ROUTES[id] as { method: string; path: string; open?: boolean };
      const board = /^(ticket|deploy|learningDecision)/.test(id);
      const report = id.startsWith("learning") && !board;
      const editPage = /^(folder|page|component)/.test(id) && route.method !== "GET";
      const blocked = learn && ((board && factory.member.id !== "developer") ||
        (report && factory.member.id !== "analyst") || (editPage && factory.member.id !== "developer") ||
        (id === "subagentRun" && factory.member.id !== "developer"));
      const handler = blocked ? () => { throw new ApiFault("invalid", "Use the member responsible for this operation."); } : handlers[id as MemberRouteId];
      if (route.open) router[route.method.toLowerCase() as Method](route.path, handler);
      else router[route.method.toLowerCase() as Method](route.path, auth.guard, handler);
    }
    routers.set(factory.member.id, router);
    http.use(memberBase(factory.member.id), router);
  }
  http.use("/m/:member", (req) => {
    throw new ApiFault("not_found", `No member ${req.params.member}. Members: ${[...routers.keys()].join(", ")}.`);
  });
  // Unprefixed health is the team's: its name and its members (open, like every health route).
  http.get(ROUTES.health.path, (_req, res) =>
    res.json({ ok: true, name: team.settings.get().name, members: team.members().map((f) => f.member.id), version: team.config.version }),
  );
  // Legacy domain calls have no member prefix. Keep their IDs and route by object owner.
  if (learn) {
    const dev = team.member("developer")!, analyst = team.member("analyst")!;
    http.get("/v1/jobs", auth.guard, (_req, res) => res.json([...dev.jobs.list(), ...analyst.jobs.list()]));
    http.get("/v1/cron", auth.guard, (_req, res) => res.json([...dev.cron.list(), ...analyst.cron.list()]));
    http.get("/v1/job-runs", auth.guard, (req, res) => {
      const job = typeof req.query.job === "string" ? req.query.job : undefined;
      const limit = Math.max(1, Math.min(Number(req.query.limit) || 20, 200));
      res.json([...dev.jobs.runs(limit, job), ...analyst.jobs.runs(limit, job)].sort((a,b) => b.id-a.id).slice(0,limit));
    });
    http.use((req, res, next) => {
      const [,v,kind,id] = req.path.split("/");
      if (v !== "v1" || !["tickets","deploy","learning-reports","jobs","job-runs","cron","pages","folders"].includes(kind)) return next();
      const toAnalyst = kind === "learning-reports" || (kind === "job-runs" && !!analyst.jobs.getRun(Number(id))) ||
        (["jobs","cron"].includes(kind) && (id === LEARNING_JOB || req.body?.job === LEARNING_JOB)) ||
        (["pages","folders"].includes(kind) && id?.startsWith("learning-friction"));
      routers.get(toAnalyst ? "analyst" : "developer")!(req, res, next);
    });
  }
  // Other unprefixed requests reach the Lead.
  http.use((req, res, next) => routers.get(team.settings.get().lead)!(req, res, next));
  http.use("/v1", (req) => {
    throw new ApiFault("not_found", `No route ${req.method} ${req.originalUrl}`);
  });
  // Generated images, team-wide. Open, like the fonts: pages render in sandboxed frames that carry no session. File
  // names hold 64 random bits, and a missing file is a 404, never the app.
  http.use("/images", express.static(imagesDir(team.config.paths.dataDir), { index: false, maxAge: "30d", immutable: true }));
  http.use("/images", (_req, res) => void res.status(404).end());
  const client = team.config.clientDir;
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
  http.use(errorMiddleware(team.log));
  return { http, hub };
}
