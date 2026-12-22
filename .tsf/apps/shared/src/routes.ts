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
  authTest: { method: "POST", path: "/v1/auth/:provider/test" },
  authKeySet: { method: "PUT", path: "/v1/auth/:provider/key" },
  authKeyDelete: { method: "DELETE", path: "/v1/auth/:provider/key" },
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
  ticketOptionOrigins: { method: "PATCH", path: "/v1/tickets/:id/option-origins" },
  ticketAnswer: { method: "POST", path: "/v1/tickets/:id/answer" },
  ticketMerge: { method: "POST", path: "/v1/tickets/:id/merge" },
  ticketLocalDiff: { method: "GET", path: "/v1/tickets/:id/local-commit/:key" },
  ticketLocalCommit: { method: "POST", path: "/v1/tickets/:id/local-commit/:key" },
  ticketCommand: { method: "POST", path: "/v1/tickets/:id/command/:key" },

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

  subagentList: { method: "GET", path: "/v1/subagents" },
  subagentGet: { method: "GET", path: "/v1/subagents/:id" },
  subagentRun: { method: "POST", path: "/v1/subagents" },
  subagentStop: { method: "POST", path: "/v1/subagents/:id/stop" },

  jobList: { method: "GET", path: "/v1/jobs" },
  jobRun: { method: "POST", path: "/v1/jobs/:id/run" },
  jobRuns: { method: "GET", path: "/v1/job-runs" },
  jobRunGet: { method: "GET", path: "/v1/job-runs/:id" },
  learningDecision: { method: "POST", path: "/v1/tickets/:id/learning-decision" },
  learningUpgrade: { method: "POST", path: "/v1/learning-reports/:id/upgrade" },
  learningFacts: { method: "GET", path: "/v1/learning-reports/:id/episodes/:episode" },
  learningGroupArchive: { method: "POST", path: "/v1/learning-reports/:id/group-archive" },
  learningBind: { method: "POST", path: "/v1/learning-reports/:id/bind" },
  learningTicket: { method: "POST", path: "/v1/learning-reports/:id/tickets" },
  learningClear: { method: "POST", path: "/v1/learning-reports/clear" },
  learningDelete: { method: "DELETE", path: "/v1/learning-reports/:id" },
  learningReport: { method: "GET", path: "/v1/learning-reports/:id" },
  jobRunStop: { method: "POST", path: "/v1/job-runs/:id/stop" },

  preferenceList: { method: "GET", path: "/v1/preferences" },
  preferenceCreate: { method: "POST", path: "/v1/preferences" },
  preferenceUpdate: { method: "PATCH", path: "/v1/preferences/:id" },
  preferenceDelete: { method: "DELETE", path: "/v1/preferences/:id" },
  preferenceRate: { method: "POST", path: "/v1/preferences/rate" },
  preferenceLoad: { method: "POST", path: "/v1/preferences/load" },

  classify: { method: "POST", path: "/v1/classify" },
  toolSummaries: { method: "GET", path: "/v1/agent/tool-summaries" },
  toolSummaryPrompt: { method: "GET", path: "/v1/agent/tool-summaries/prompt" },
  toolSummaryTotal: { method: "GET", path: "/v1/agent/tool-summaries/total" },
  componentList: { method: "GET", path: "/v1/components" },
  componentSave: { method: "PUT", path: "/v1/components/:name" },
  componentDelete: { method: "DELETE", path: "/v1/components/:name" },

  ui: { method: "POST", path: "/v1/ui" },

  // Level 3: the team. These never take a /m/<id> prefix: one team, one set.
  teamGet: { method: "GET", path: "/v1/team" },
  teamPatch: { method: "PATCH", path: "/v1/team" },
  teamStream: { method: "GET", path: "/v1/team/stream" },
  conversationList: { method: "GET", path: "/v1/team/conversations" },
  conversationCreate: { method: "POST", path: "/v1/team/conversations" },
  conversationGet: { method: "GET", path: "/v1/team/conversations/:id" },
  conversationUpdate: { method: "PATCH", path: "/v1/team/conversations/:id" },
  conversationPost: { method: "POST", path: "/v1/team/conversations/:id/messages" },
  /** The engineer answers a decision card. Agents ask with team_ask; no agent tool answers. */
  conversationDecide: { method: "POST", path: "/v1/team/conversations/:id/messages/:mid/decision" },
  decisionList: { method: "GET", path: "/v1/team/decisions" },
  conversationPromptGet: { method: "GET", path: "/v1/team/conversation-prompt" },
  conversationPromptSet: { method: "PUT", path: "/v1/team/conversation-prompt" },
} as const satisfies Record<string, { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; open?: boolean }>;

export type RouteId = keyof typeof ROUTES;

/** Routes that belong to the team, not to one member: mounted once, never under /m/<id>. */
export const TEAM_ROUTES = [
  "teamGet",
  "teamPatch",
  "teamStream",
  "conversationList",
  "conversationCreate",
  "conversationGet",
  "conversationUpdate",
  "conversationPost",
  "conversationDecide",
  "decisionList",
  "conversationPromptGet",
  "conversationPromptSet",
] as const satisfies readonly RouteId[];
export const isTeamRoute = (id: RouteId): boolean => (TEAM_ROUTES as readonly RouteId[]).includes(id);

/** The base path of one member's routes: /m/<id>. Unprefixed /v1 routes reach the Lead. */
export const memberBase = (id: string): string => `/m/${encodeURIComponent(id)}`;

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
