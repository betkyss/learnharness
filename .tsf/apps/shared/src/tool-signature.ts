// A tool's definition in three readable forms for Settings > Tools: minimal JSON, TypeScript and Python. Each shows the
// function name, its parameters from the tool's JSON schema, and the return type. Every tool returns text to the agent,
// so the return type is a string in each form.
export type SignatureFormat = "json" | "typescript" | "python";

interface Schema {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  anyOf?: Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  patternProperties?: Record<string, Schema>;
  additionalProperties?: Schema | boolean;
}

const fields = (s: Schema) => {
  const required = new Set(s.required ?? []);
  return Object.entries(s.properties ?? {}).map(([name, schema]) => ({ name, schema, required: required.has(name) }));
};
/** The value type of a record (Type.Record), or undefined for a plain object. */
const recordOf = (s: Schema): Schema | undefined =>
  Object.values(s.patternProperties ?? {})[0] ?? (typeof s.additionalProperties === "object" ? s.additionalProperties : undefined);

// ---------------------------------------------------------------- minimal JSON

function jsonType(s: Schema = {}): unknown {
  if (s.const !== undefined) return s.const;
  if (s.enum) return `one of: ${s.enum.join(", ")}`;
  if (s.anyOf) return `one of: ${s.anyOf.map((a) => JSON.stringify(jsonType(a))).join(", ")}`;
  if (s.type === "array") return [jsonType(s.items)];
  if (s.type === "object") {
    const record = recordOf(s);
    if (record) return { "<key>": jsonType(record) };
    return Object.fromEntries(fields(s).map((f) => [`${f.name}${f.required ? "" : "?"}`, jsonType(f.schema)]));
  }
  return s.type === "integer" ? "integer" : (s.type ?? "any");
}

/** A value on one line, with spaces: `{ "find": "string", "replace": "string" }`. */
function inline(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(inline).join(", ")}]`;
  if (v && typeof v === "object") {
    const entries = Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`);
    return entries.length ? `{ ${entries.join(", ")} }` : "{}";
  }
  return JSON.stringify(v);
}

// ---------------------------------------------------------------- TypeScript

function tsType(s: Schema = {}): string {
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  if (s.anyOf) return s.anyOf.map(tsType).join(" | ");
  if (s.type === "integer" || s.type === "number") return "number";
  if (s.type === "string" || s.type === "boolean" || s.type === "null") return s.type;
  if (s.type === "array") {
    const inner = tsType(s.items);
    return /[ |]/.test(inner) && !inner.startsWith("{") ? `(${inner})[]` : `${inner}[]`;
  }
  if (s.type === "object") {
    const record = recordOf(s);
    if (record) return `Record<string, ${tsType(record)}>`;
    const fs = fields(s);
    return fs.length ? `{ ${fs.map((f) => `${f.name}${f.required ? "" : "?"}: ${tsType(f.schema)}`).join("; ")} }` : "object";
  }
  return "unknown";
}

// ---------------------------------------------------------------- Python

function pyType(s: Schema = {}): string {
  if (s.const !== undefined) return `Literal[${JSON.stringify(s.const)}]`;
  if (s.enum) return `Literal[${s.enum.map((v) => JSON.stringify(v)).join(", ")}]`;
  if (s.anyOf) return `Union[${s.anyOf.map(pyType).join(", ")}]`;
  if (s.type === "string") return "str";
  if (s.type === "integer") return "int";
  if (s.type === "number") return "float";
  if (s.type === "boolean") return "bool";
  if (s.type === "null") return "None";
  if (s.type === "array") return `list[${pyType(s.items)}]`;
  if (s.type === "object") {
    const record = recordOf(s);
    return record ? `dict[str, ${pyType(record)}]` : "dict";
  }
  return "Any";
}

/** For a dict parameter, its keys as a trailing comment: `# {find: str, replace: str}`. */
function pyShape(s: Schema = {}): string {
  const obj = s.type === "array" ? s.items : s;
  if (obj?.type !== "object" || recordOf(obj) || !obj.properties) return "";
  return `  # {${fields(obj).map((f) => `${f.name}${f.required ? "" : "?"}: ${pyType(f.schema)}`).join(", ")}}`;
}

// ---------------------------------------------------------------- the three forms

export function toolSignature(name: string, parameters: unknown, format: SignatureFormat): string {
  const schema = (parameters ?? {}) as Schema;
  const fs = fields(schema);
  if (format === "json") {
    const params = Object.entries(jsonType({ ...schema, type: "object" }) as Record<string, unknown>);
    const body = params.length ? `{\n${params.map(([k, v]) => `    ${JSON.stringify(k)}: ${inline(v)}`).join(",\n")}\n  }` : "{}";
    return `{\n  "name": ${JSON.stringify(name)},\n  "params": ${body},\n  "returns": "string"\n}`;
  }
  if (format === "typescript") {
    if (!fs.length) return `function ${name}(): string;`;
    return `function ${name}(args: {\n${fs.map((f) => `  ${f.name}${f.required ? "" : "?"}: ${tsType(f.schema)};`).join("\n")}\n}): string;`;
  }
  if (!fs.length) return `def ${name}() -> str: ...`;
  const ordered = [...fs.filter((f) => f.required), ...fs.filter((f) => !f.required)];
  const lines = ordered.map((f) => `    ${f.name}: ${f.required ? pyType(f.schema) : `Optional[${pyType(f.schema)}] = None`},${pyShape(f.schema)}`);
  return `def ${name}(\n${lines.join("\n")}\n) -> str: ...`;
}
