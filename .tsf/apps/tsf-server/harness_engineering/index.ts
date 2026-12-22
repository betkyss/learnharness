// The extension catalog: every extension the factory agent can run, in install order. Settings > Harness lists them;
// Settings > Tools lists their tools. Add an extension here (see .claude/skills/tsf/cookbooks/add-extension.md).
// `subagent` is installed for specialized subagents only: the factory agent never runs it and the UI never lists it.
// Level 3: each member installs the ids its team entry lists (selectExtensions in src/factory/factory.ts).
import type { ExtensionEntry, FactoryDeps } from "../src/factory/deps.ts";
import { classifierExtension } from "./classifier/classifier.ts";
import { codingExtension } from "./coding/coding.ts";
import { factoryExtension } from "./factory/factory.ts";
import { identityExtension } from "./identity/identity.ts";
import { imagesExtension } from "./images/images.ts";
import { jobsExtension } from "./jobs/jobs.ts";
import { kanbanExtension } from "./kanban/kanban.ts";
import { pagesExtension } from "./pages/pages.ts";
import { preferencesExtension } from "./preferences/preferences.ts";
import { subagentBaseExtension, subagentsExtension } from "./subagents/subagents.ts";
import { telegramExtension } from "./telegram/telegram.ts";
import { toolSummaryExtension } from "./tool-summary/tool-summary.ts";
import { teamExtension } from "./team/team.ts";
import { tsfExtension } from "./tsf/tsf.ts";

export { FAUX_RULES } from "./factory/faux.ts";

export function createExtensions(deps: FactoryDeps): ExtensionEntry[] {
  return [
    factoryExtension(deps),
    identityExtension(deps),
    codingExtension(),
    pagesExtension(deps),
    imagesExtension(deps),
    preferencesExtension(deps),
    subagentsExtension(deps),
    jobsExtension(deps),
    classifierExtension(deps),
    toolSummaryExtension(),
    tsfExtension(deps),
    kanbanExtension(deps),
    telegramExtension(deps),
    teamExtension(deps),
    subagentBaseExtension(deps),
  ];
}
