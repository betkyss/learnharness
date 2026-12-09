// One bearer token guards the API. Agents and scripts send `Authorization: Bearer <token>`. The browser trades the
// token once for an HttpOnly session cookie (GET /auth?token=..., which `just tsf open` builds), so no page script
// ever holds it. Compared as sha256 digests with timingSafeEqual. Browsers share cookies across ports on one host, so
// each factory names its cookie after its own token: factories on 127.0.0.1:4960 and :4970 stay signed in side by side.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler, Response, Router } from "express";
import express from "express";
import { ApiFault } from "./errors.ts";

const digest = (value: string) => createHash("sha256").update(value).digest();
const sessionValue = (token: string) => createHash("sha256").update(`tsf-session:${token}`).digest("base64url");

function cookieOf(req: Request, name: string): string | undefined {
  for (const part of (req.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export function authenticate(token: string): { identify: RequestHandler; guard: RequestHandler; routes: Router } {
  const tokenDigest = digest(token);
  const session = sessionValue(token);
  const sessionDigest = digest(session);
  const COOKIE = `tsf_session_${digest(session).subarray(0, 4).toString("hex")}`;
  const matches = (presented: string | undefined, expected: Buffer) => !!presented && timingSafeEqual(digest(presented), expected);

  const setCookie = (req: Request, res: Response) => {
    const secure = req.secure || req.get("x-forwarded-proto") === "https";
    res.setHeader("set-cookie", `${COOKIE}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure ? "; Secure" : ""}`);
  };

  const identify: RequestHandler = (req, res, next) => {
    const header = req.get("authorization") ?? "";
    const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
    res.locals.authed = matches(bearer, tokenDigest) || matches(cookieOf(req, COOKIE), sessionDigest);
    next();
  };

  const guard: RequestHandler = (_req, res, next) => {
    if (!res.locals.authed) {
      res.set("www-authenticate", 'Bearer realm="tsf"');
      throw new ApiFault("unauthorized", "Missing or invalid token. Open the factory with: just tsf open");
    }
    next();
  };

  const routes = express.Router();
  // A login link: trade the token for the session cookie, then land on the app without the token in the address bar.
  routes.get("/auth", (req, res) => {
    if (!matches(String(req.query.token ?? ""), tokenDigest)) return res.redirect(302, "/?auth=failed");
    setCookie(req, res);
    res.redirect(302, "/");
  });
  // The lock screen's form.
  routes.post("/auth", express.json({ limit: "4kb" }), (req, res) => {
    if (!matches(String(req.body?.token ?? ""), tokenDigest)) throw new ApiFault("unauthorized", "That token does not match this factory.");
    setCookie(req, res);
    res.status(204).end();
  });
  routes.post("/auth/logout", (_req, res) => {
    res.setHeader("set-cookie", `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    res.status(204).end();
  });
  return { identify, guard, routes };
}
