// The jobs extension: the factory agent's side of Settings > Jobs. List the job files, start a run (an id comes back at
// once), read a run's status, steps and result any time after, and stop one. The agent runs and schedules jobs; the
// in-loop agent writes them.
import { join } from "node:path";
import { defineExtension } from "@earendil-works/pi-durable";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { fileSection } from "../section.ts";
import { learningEpisodeTool, learningGroupArchiveTool } from "./tools/episode.ts";
import { jobsListTool, jobsReadTool, jobsRunTool, jobsStopTool } from "./tools/jobs.ts";

export function jobsExtension(deps: FactoryDeps): ExtensionEntry {
  const reports = !["developer", "lead"].includes(deps.member.id);
  return {
    extension: defineExtension({
      name: "jobs",
      tools: [jobsListTool(deps), jobsRunTool(deps), jobsReadTool(deps), jobsStopTool(deps), ...(reports ? [learningEpisodeTool(deps), learningGroupArchiveTool(deps)] : [])],
      sections: [fileSection("jobs", join(deps.config.harnessDir, "jobs", "prompt.md"), deps),
        ...(reports ? [fileSection("learning", join(deps.config.harnessDir, "jobs", "learning.md"), deps)] : [])],
    }),
    title: "Durable jobs",
    description: "jobs_list, jobs_run, jobs_read and jobs_stop: start prebuilt workflows of code plus agents, get a run id, read the result any time after.",
  };
}
