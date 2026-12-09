// Tool helpers: results the model can act on, errors that teach the fix, exactly-once effects, readable signatures.
import type { Context, JsonValue } from "@earendil-works/chord";
import type { Static, TSchema } from "@earendil-works/pi-ai";
import {
  defineDoc,
  defineTool,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolRegistration,
  type Tx,
} from "@earendil-works/pi-durable";

export interface AppToolSpec<P extends TSchema, D extends JsonValue = JsonValue>
  extends Omit<ToolRegistration<P, D>, "prepareArguments"> {
  /**
   * Top-level string fields that must hold one of these values. Checked before schema validation, so a wrong value
   * comes back listing every valid value and an example call instead of a schema error.
   */
  enums?: Record<string, readonly string[]>;
  example?: Record<string, unknown>;
}

/** Models sometimes send an array or object field as a JSON string. Parse it back when the schema wants one. */
function unstring(schema: TSchema, args: unknown): unknown {
  const props = (schema as { properties?: Record<string, { type?: string }> }).properties;
  if (!props || !args || typeof args !== "object") return args;
  const out = { ...(args as Record<string, unknown>) };
  for (const [field, prop] of Object.entries(props)) {
    const value = out[field];
    if (typeof value !== "string" || (prop.type !== "array" && prop.type !== "object")) continue;
    try {
      const parsed = JSON.parse(value) as unknown;
      if (prop.type === "array" ? Array.isArray(parsed) : parsed && typeof parsed === "object" && !Array.isArray(parsed)) out[field] = parsed;
    } catch {
      // Not JSON: schema validation reports it.
    }
  }
  return out;
}

export function defineAppTool<P extends TSchema, D extends JsonValue = JsonValue>(spec: AppToolSpec<P, D>): ToolRegistration<P, D> {
  const { enums, example, ...tool } = spec;
  return defineTool<P, D>({
    ...tool,
    prepareArguments: (raw: unknown) => {
      const args = unstring(tool.parameters, raw);
      if (enums && args && typeof args === "object")
        for (const [field, allowed] of Object.entries(enums)) {
          const value = (args as Record<string, unknown>)[field];
          if (value === undefined || (typeof value === "string" && allowed.includes(value))) continue;
          const hint = example ? ` Example call: ${JSON.stringify(example)}` : "";
          throw new Error(`${tool.name}: "${field}" must be one of: ${allowed.join(", ")}. You sent ${JSON.stringify(value)}.${hint}`);
        }
      return args as Static<P>;
    },
  });
}

export function toolText<D extends JsonValue = JsonValue>(text: string, details?: D): ToolExecutionResult<D> {
  return { output: [{ type: "text", text }], ...(details === undefined ? {} : { details }) };
}

/** A failed call the model can fix: returned, not thrown, with the fix spelled out. */
export function toolError(message: string, hints: string[] = []): ToolExecutionResult {
  return { isError: true, output: [{ type: "text", text: [message, ...hints.map((h) => `Fix: ${h}`)].join("\n") }] };
}

/** Task-scoped receipt: the effect and its record commit together. */
const TaskReceipt = defineDoc<{ value: JsonValue }>({
  kind: "tsf.receipt",
  version: 1,
  scope: "task",
  initial: () => ({ value: null }),
});

/**
 * Run `fn` at most once per tool task, inside one commit. A replay after a crash returns the stored value instead of
 * doing the work twice. `fn` should only touch storage the factory owns (SQLite, settings) and be idempotent by id.
 */
export async function onceInCommit<T extends JsonValue>(api: ToolExecutionApi, ctx: Context, fn: (tx: Tx) => Promise<T> | T): Promise<T> {
  return api.commit(async (tx) => {
    const receipt = await tx.doc(TaskReceipt, api.taskId);
    if (receipt.value !== null) return receipt.value as T;
    const value = await fn(tx);
    receipt.value = value;
    return value;
  }, ctx);
}

/** A tool's parameters as a short TypeScript-like signature, for the Tools settings list. */
export function signatureOf(schema: unknown): string {
  const s = schema as { properties?: Record<string, unknown>; required?: string[] };
  if (!s?.properties) return "()";
  const required = new Set(s.required ?? []);
  const fields = Object.entries(s.properties).map(([name, value]) => `${name}${required.has(name) ? "" : "?"}: ${typeOf(value)}`);
  return `({ ${fields.join(", ")} })`;
}

function typeOf(schema: unknown, depth = 0): string {
  const s = schema as {
    type?: string;
    const?: unknown;
    enum?: unknown[];
    anyOf?: unknown[];
    items?: unknown;
    properties?: Record<string, unknown>;
    required?: string[];
  };
  if (!s || typeof s !== "object") return "unknown";
  // Choices read as a list, not a TypeScript union: the factory's UI never shows a pipe.
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return `(${s.enum.map((v) => JSON.stringify(v)).join(", ")})`;
  if (s.anyOf) return `(${s.anyOf.map((v) => typeOf(v, depth)).join(", ")})`;
  if (s.type === "integer" || s.type === "number") return "number";
  if (s.type === "string" || s.type === "boolean" || s.type === "null") return s.type;
  if (s.type === "array") return `${typeOf(s.items, depth)}[]`;
  if (s.type === "object") {
    if (!s.properties || depth > 1) return "object";
    const required = new Set(s.required ?? []);
    return `{ ${Object.entries(s.properties)
      .map(([k, v]) => `${k}${required.has(k) ? "" : "?"}: ${typeOf(v, depth + 1)}`)
      .join("; ")} }`;
  }
  return "unknown";
}
