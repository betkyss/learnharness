// The extension catalog: every extension the factory agent can run, in install order. Settings > Extensions lists them;
// Settings > Tools lists their tools. Add an extension here (see .claude/skills/tsf/cookbooks/add-extension.md).
import type { ExtensionEntry, FactoryDeps } from "../src/factory/deps.ts";
import { codingExtension } from "./coding/coding.ts";
import { factoryExtension } from "./factory/factory.ts";
import { imagesExtension } from "./images/images.ts";
import { kanbanExtension } from "./kanban/kanban.ts";
import { pagesExtension } from "./pages/pages.ts";
import { tsfExtension } from "./tsf/tsf.ts";

export { FAUX_RULES } from "./factory/faux.ts";

export function createExtensions(deps: FactoryDeps): ExtensionEntry[] {
  return [factoryExtension(deps), codingExtension(), pagesExtension(deps), imagesExtension(deps), tsfExtension(deps), kanbanExtension(deps)];
}
