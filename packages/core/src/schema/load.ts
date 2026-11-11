import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { GroupNode, Node, Schema } from "./types.js";

/** Installed schemas, one file per module. */
export const DEFAULT_SCHEMA_DIR = "/usr/share/smartmet/config-schema";

/** Schemas by module id, with `extends` merged. */
export class SchemaRegistry {
  private readonly schemas = new Map<string, Schema>();

  add(schema: Schema): void {
    if (schema.schema !== "smartmet-config-schema/1")
      throw new Error(`${schema.source ?? schema.module}: unsupported schema format ${String(schema.schema)}`);
    const existing = this.schemas.get(schema.module);
    if (existing)
      throw new Error(`Two schemas for ${schema.module}: ${existing.source ?? "?"} and ${schema.source ?? "?"}`);
    this.schemas.set(schema.module, schema);
  }

  modules(): string[] {
    return [...this.schemas.keys()].sort();
  }

  /** The schema for a module with extended schemas merged, or undefined. */
  get(module: string): { schema: Schema; defs: Record<string, Node> } | undefined {
    const schema = this.schemas.get(module);
    if (!schema) return undefined;
    return this.merge(schema, new Set());
  }

  private merge(schema: Schema, seen: Set<string>): { schema: Schema; defs: Record<string, Node> } {
    if (seen.has(schema.module)) throw new Error(`Schema ${schema.module} extends itself`);
    seen.add(schema.module);
    let defs: Record<string, Node> = {};
    let settings: Record<string, Node> = {};
    for (const base of schema.extends ?? []) {
      const b = this.schemas.get(base);
      if (!b) throw new Error(`${schema.module} extends ${base}, which is not loaded`);
      const merged = this.merge(b, seen);
      defs = { ...defs, ...merged.defs };
      settings = { ...settings, ...(merged.schema.root.settings ?? {}) };
    }
    defs = { ...defs, ...(schema.defs ?? {}) };
    const root: GroupNode = { ...schema.root, settings: { ...settings, ...(schema.root.settings ?? {}) } };
    return { schema: { ...schema, root }, defs };
  }
}

function isSchemaFile(file: string): boolean {
  try {
    return statSync(file).isFile() && readFileSync(file, "utf8").includes('"smartmet-config-schema/');
  } catch {
    return false;
  }
}

function readSchema(file: string): Schema {
  const schema = JSON.parse(readFileSync(file, "utf8")) as Schema;
  schema.source = file;
  return schema;
}

/**
 * Loads schemas from files and directories (every *.json in a directory). A directory that holds
 * SmartMet module checkouts (such as ~/hub) is searched for <repo>/cnf/config-schema.json.
 */
export function loadSchemas(paths: string[]): SchemaRegistry {
  const registry = new SchemaRegistry();
  const files: string[] = [];
  for (const p of paths) {
    if (!existsSync(p)) continue;
    if (statSync(p).isFile()) {
      files.push(p);
      continue;
    }
    // A directory of installed schemas, or of module checkouts: other JSON files are skipped.
    const direct = readdirSync(p)
      .filter((f) => f.endsWith(".json"))
      .map((f) => join(p, f))
      .filter(isSchemaFile);
    files.push(...direct);
    if (direct.length === 0) files.push(...findRepoSchemas(p, 3));
  }
  for (const f of files) registry.add(readSchema(f));
  return registry;
}

function findRepoSchemas(dir: string, depth: number): string[] {
  const out: string[] = [];
  const own = join(dir, "cnf", "config-schema.json");
  if (existsSync(own)) out.push(own);
  if (depth === 0) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
    out.push(...findRepoSchemas(join(dir, entry.name), depth - 1));
  }
  return out;
}
