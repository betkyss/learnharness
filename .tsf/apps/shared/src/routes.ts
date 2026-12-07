// Every HTTP route, in one table. The server mounts these, and the browser and CLI call them by id. All routes need the
// bearer token (or the browser's session cookie) except the ones marked open.
export const ROUTES = {
  health: { method: "GET", path: "/v1/health", open: true },
  state: { method: "GET", path: "/v1/state" },
  stream: { method: "GET", path: "/v1/stream" },

  send: { method: "POST", path: "/v1/agent/messages" },
  upload: { method: "POST", path: "/v1/uploads" },
  abort: { method: "POST", path: "/v1/agent/abort" },
  compact: { method: "POST", path: "/v1/agent/compact" },
  reset: { method: "POST", path: "/v1/agent/reset" },
  transcript: { method: "GET", path: "/v1/agent/transcript" },
  promptGet: { method: "GET", path: "/v1/agent/prompt" },
  promptSet: { method: "PUT", path: "/v1/agent/prompt" },

  settingsGet: { method: "GET", path: "/v1/settings" },
  settingsPatch: { method: "PATCH", path: "/v1/settings" },
  authStatus: { method: "GET", path: "/v1/auth" },
  authLogin: { method: "POST", path: "/v1/auth/:provider/login" },
  authCode: { method: "POST", path: "/v1/auth/:provider/code" },
  authCancel: { method: "POST", path: "/v1/auth/:provider/cancel" },
  authRefresh: { method: "POST", path: "/v1/auth/:provider/refresh" },
  authLogout: { method: "DELETE", path: "/v1/auth/:provider" },
  toolSet: { method: "PATCH", path: "/v1/tools/:name" },
  extensionSet: { method: "PATCH", path: "/v1/extensions/:name" },

  cronList: { method: "GET", path: "/v1/cron" },
  cronCreate: { method: "POST", path: "/v1/cron" },
  cronUpdate: { method: "PATCH", path: "/v1/cron/:id" },
  cronDelete: { method: "DELETE", path: "/v1/cron/:id" },
  cronRun: { method: "POST", path: "/v1/cron/:id/run" },

  pageList: { method: "GET", path: "/v1/pages" },
  pageGet: { method: "GET", path: "/v1/pages/:id" },
  pageCreate: { method: "POST", path: "/v1/pages" },
  pageUpdate: { method: "PATCH", path: "/v1/pages/:id" },
  pageDelete: { method: "DELETE", path: "/v1/pages/:id" },
  folderCreate: { method: "POST", path: "/v1/folders" },
  folderUpdate: { method: "PATCH", path: "/v1/folders/:id" },
  folderDelete: { method: "DELETE", path: "/v1/folders/:id" },

  ticketList: { method: "GET", path: "/v1/tickets" },
  ticketGet: { method: "GET", path: "/v1/tickets/:id" },
  ticketCreate: { method: "POST", path: "/v1/tickets" },
  ticketUpdate: { method: "PATCH", path: "/v1/tickets/:id" },
  ticketDelete: { method: "DELETE", path: "/v1/tickets/:id" },
  ticketNote: { method: "POST", path: "/v1/tickets/:id/notes" },
  ticketProof: { method: "POST", path: "/v1/tickets/:id/proofs" },
  ticketProofDelete: { method: "DELETE", path: "/v1/tickets/:id/proofs/:proofId" },
  ticketAnswer: { method: "POST", path: "/v1/tickets/:id/answer" },
  ticketMerge: { method: "POST", path: "/v1/tickets/:id/merge" },

  deployStatus: { method: "GET", path: "/v1/deploy/status" },
  deployRun: { method: "POST", path: "/v1/deploy/run" },

  snippetList: { method: "GET", path: "/v1/snippets" },
  snippetCreate: { method: "POST", path: "/v1/snippets" },
  snippetUpdate: { method: "PATCH", path: "/v1/snippets/:id" },
  snippetDelete: { method: "DELETE", path: "/v1/snippets/:id" },

  themeList: { method: "GET", path: "/v1/themes" },
  themeCreate: { method: "POST", path: "/v1/themes" },
  themeUpdate: { method: "PATCH", path: "/v1/themes/:id" },
  themeDelete: { method: "DELETE", path: "/v1/themes/:id" },

  traces: { method: "GET", path: "/v1/traces" },
  trace: { method: "GET", path: "/v1/traces/:id" },

  ui: { method: "POST", path: "/v1/ui" },
} as const satisfies Record<string, { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; open?: boolean }>;

export type RouteId = keyof typeof ROUTES;

export function routePath(
  id: RouteId,
  params: Record<string, string | number> = {},
  query: Record<string, string | number | boolean | undefined> = {},
): string {
  const path = ROUTES[id].path.replace(/:(\w+)/g, (_, key: string) => {
    if (params[key] === undefined) throw new Error(`Route ${id} needs :${key}`);
    return encodeURIComponent(String(params[key]));
  });
  const qs = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
  return qs ? `${path}?${qs}` : path;
}
