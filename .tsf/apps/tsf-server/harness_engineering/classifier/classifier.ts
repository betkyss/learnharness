// The classifier extension: ask_classifier_model, a cheap typed classifier the agent can call for many small judgments.
import { join } from "node:path";
import { defineExtension } from "@earendil-works/pi-durable";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { fileSection } from "../section.ts";
import { askClassifierModelTool } from "./tools/ask-classifier-model.ts";

export function classifierExtension(deps: FactoryDeps): ExtensionEntry {
  return {
    extension: defineExtension({
      name: "classifier",
      tools: [askClassifierModelTool(deps)],
      sections: [fileSection("classifier", join(deps.config.harnessDir, "classifier", "prompt.md"), deps)],
    }),
    title: "Classifier model",
    description: "ask_classifier_model: typed yes/no, choice and score answers in about 300 ms for a fraction of a cent.",
  };
}
