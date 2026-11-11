import { Secret } from "../secrets.js";
import type { Loc } from "../types.js";
import { lookup, type Group, type Scalar, type Value } from "./tree.js";

/**
 * Spine's configuration conventions on top of libconfig: `$(VAR)` expansion (ConfigTools
 * expandVariables), host overrides (find_host_setting) and path settings (fixPathSetting).
 */

export interface UnknownVariable {
  name: string;
  loc: Loc;
}

/**
 * Expands `$(VAR)` in every string of the tree in place, as spine's expandVariables does: the
 * variable is a string setting at that path from the root, or else an environment variable. A
 * setting may not refer to itself (USER=$(USER) takes the environment). Returns the variables that
 * could not be resolved; their references are left as they are.
 */
export function expandVariables(root: Group, env: Record<string, string | undefined>): UnknownVariable[] {
  const unknown: UnknownVariable[] = [];
  const visit = (value: Value, name: string | undefined): void => {
    switch (value.kind) {
      case "scalar":
        if (value.type === "string" && typeof value.value === "string" && value.value.includes("$("))
          value.value = expandString(root, env, value, name, unknown);
        break;
      case "group":
        for (const m of value.members) visit(m.value, m.name);
        break;
      case "list":
      case "array":
        for (const item of value.items) visit(item, name);
        break;
    }
  };
  visit(root, undefined);
  return unknown;
}

function expandString(
  root: Group,
  env: Record<string, string | undefined>,
  scalar: Scalar,
  name: string | undefined,
  unknown: UnknownVariable[],
): string | Secret {
  let result = "";
  let rest = scalar.value as string;
  let secret = false;
  for (;;) {
    const p1 = rest.indexOf("$(");
    if (p1 < 0) break;
    const p2 = rest.indexOf(")", p1 + 1);
    if (p2 < 0) break;
    const variable = rest.slice(p1 + 2, p2);
    let replacement: string | undefined;
    const setting = variable !== name ? lookup(root, variable) : undefined;
    if (setting && setting.kind === "scalar" && setting.type === "string") {
      if (setting.value instanceof Secret) secret = true;
      else replacement = setting.value as string;
    } else if (env[variable] !== undefined) {
      replacement = env[variable];
    }
    if (replacement === undefined) {
      if (!secret) unknown.push({ name: variable, loc: scalar.loc });
      replacement = `$(${variable})`;
    }
    result += rest.slice(0, p1) + replacement;
    rest = rest.slice(p2 + 1);
  }
  result += rest;
  return secret ? new Secret(result) : result;
}

/** The `overrides` entries that apply to a host: names match case-insensitively as prefixes. */
function matchingOverrides(root: Group, host: string): number[] {
  const overrides = lookup(root, "overrides");
  if (!overrides || (overrides.kind !== "list" && overrides.kind !== "array")) return [];
  const result: number[] = [];
  overrides.items.forEach((entry, i) => {
    if (entry.kind !== "group") return;
    const names = lookup(entry, "name");
    if (!names || (names.kind !== "array" && names.kind !== "list")) return;
    for (const n of names.items) {
      if (n.kind === "scalar" && typeof n.value === "string" && host.toLowerCase().startsWith(n.value.toLowerCase())) {
        result.push(i);
        return;
      }
    }
  });
  return result;
}

/**
 * Looks up a setting for a host as spine's find_host_setting does: the first matching override
 * entry that has the setting wins, otherwise the base setting.
 */
export function hostLookup(root: Group, host: string, path: string): Value | undefined {
  for (const i of matchingOverrides(root, host)) {
    const v = lookup(root, `overrides.[${i}].${path}`);
    if (v) return v;
  }
  return lookup(root, path);
}

/** Resolves a path setting as spine's fixPathSetting does: relative to the setting's file. */
export function fixPath(value: string, loc: Loc): string {
  if (value === "" || value.startsWith("/")) return value;
  const dir = loc.file.replace(/\/[^/]*$/, "");
  return dir ? `${dir}/${value}` : value;
}
