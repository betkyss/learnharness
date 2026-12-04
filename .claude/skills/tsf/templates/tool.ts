// status_page: read a service's public status page, so the agent can tell an outage from a bug in our code.
// Copy to .tsf/apps/tsf-server/harness_engineering/<extension>/tools/<tool-name>.ts, rename, and register it in the
// extension's `tools: [...]`. Imports below resolve from that location.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";

const PAGES = {
  github: "https://www.githubstatus.com/api/v2/summary.json",
  openai: "https://status.openai.com/api/v2/summary.json",
} as const;
const SERVICES = Object.keys(PAGES) as (keyof typeof PAGES)[];

export function statusPageTool(deps: FactoryDeps) {
  return defineAppTool({
    // snake_case, unique across every extension. The model picks tools by name and description.
    name: "status_page",
    description: "Read a service's public status page: the overall status and every component that is not operational.",
    parameters: Type.Object({
      // StringEnum, not Type.Union of literals: every provider accepts it.
      service: StringEnum(SERVICES, { description: "Which status page." }),
    }),
    // A wrong enum value comes back listing the valid ones and this example, instead of a schema error.
    enums: { service: SERVICES },
    example: { service: "github" },
    // "safe": rerunning after a crash is harmless (a read). Leave replay out for tools with side effects; a crash then
    // returns "interrupted" to the model instead of running the effect twice.
    replay: "safe",
    execute: async (args) => {
      // Secrets come from the codebase root .env, already loaded into process.env: process.env.MY_API_KEY.
      const res = await fetch(PAGES[args.service], { signal: AbortSignal.timeout(15_000) });
      // A failed call the model can act on: return toolError with the fix, do not throw.
      if (!res.ok) return toolError(`${args.service} status page answered HTTP ${res.status}.`, ["Try again in a minute."]);
      const data = (await res.json()) as {
        status: { indicator: string; description: string };
        components: { name: string; status: string }[];
      };
      const degraded = data.components.filter((c) => c.status !== "operational");
      deps.log.info("tool.status_page", { service: args.service, indicator: data.status.indicator });
      // Text for the model; details (JSON) for the UI and traces.
      return toolText(
        [
          `${args.service}: ${data.status.description}`,
          ...(degraded.length ? degraded.map((c) => `- ${c.name}: ${c.status.replace(/_/g, " ")}`) : ["Every component is operational."]),
        ].join("\n"),
        { indicator: data.status.indicator, degraded: degraded.map((c) => c.name) },
      );
    },
  });
}
