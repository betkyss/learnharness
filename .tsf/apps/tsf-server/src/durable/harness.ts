// openHarness: one pi-durable Harness on SQLite with the app's extensions, an environment per conversation directory,
// live compaction settings, retries and a PID lock. Every agent the factory runs is a durable agent on this harness.
import type { Context } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness, type Conversation, type Extension, type Registry } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { CompactionPolicyShape } from "@tsf/shared";
import { lockFile } from "./lock.ts";
import type { LoggerLike } from "./log.ts";
import type { ModelCatalog } from "./models.ts";

export interface HarnessOptions {
  dbPath: string;
  catalog: ModelCatalog;
  /** Installed in order; also the default selection for new conversations. */
  extensions: readonly Extension[];
  /** Read before every request, so a change applies from the next one. */
  compaction: () => CompactionPolicyShape;
  /** Where tools run when a conversation has no cwd. */
  defaultCwd: string;
  log: LoggerLike;
}

export interface DurableHarness {
  readonly harness: Harness;
  readonly registry: Registry;
  readonly ctx: Context;
  close(): Promise<void>;
}

/** Variables tools see in bash. API keys stay out: the agent works in the codebase, not in the server's secrets. */
const SHELL_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "TERM", "TZ", "NVM_DIR"];

export async function openHarness(options: HarnessOptions): Promise<DurableHarness> {
  const unlock = lockFile(`${options.dbPath}.lock`);
  const registry = createRegistry();
  for (const extension of options.extensions) registry.install(extension);
  const shellEnv = Object.fromEntries(SHELL_ENV.flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])));
  const ctx = BACKGROUND_CONTEXT;
  let harness: Harness;
  try {
    harness = await Harness.open(
      await openNodeSqliteStorage(options.dbPath),
      {
        models: options.catalog.models,
        registry,
        env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? options.defaultCwd, shellEnv }),
        settings: {
          extensions: options.extensions,
          stream: { timeoutMs: 300_000, maxRetries: 2 },
          retry: { enabled: true, maxRetries: 4, baseDelayMs: 2000, maxAgentDelayMs: 60_000 },
          get compaction() {
            return options.compaction();
          },
          progress: { partialIntervalMs: 100, outputIntervalMs: 100 },
          toolExecution: "parallel",
        },
        onReport: (error) => options.log.error("durable.report", { error: String(error) }),
      },
      ctx,
    );
  } catch (error) {
    unlock();
    throw error;
  }
  let closed = false;
  return {
    harness,
    registry,
    ctx,
    async close() {
      if (closed) return;
      closed = true;
      try {
        await harness.close(ctx);
      } finally {
        unlock();
      }
    },
  };
}

/** Every section the conversation's next request would carry, rendered now, in order. */
export async function renderSections(
  harness: Harness,
  conversation: Conversation,
  env: NodeExecutionEnv | undefined,
  ctx: Context,
): Promise<{ key: string; text: string }[]> {
  const agent = await conversation.agent(ctx);
  const out: { key: string; text: string }[] = [];
  for (const section of agent.sections) {
    const text = await section.render({ conversationId: conversation.id, agent, env, shown: {}, read: harness }, ctx);
    if (text === undefined) continue;
    out.push({ key: section.key, text: section.tag === false ? text : `<${section.key}>\n${text}\n</${section.key}>` });
  }
  return out;
}
