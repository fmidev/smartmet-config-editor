import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "./types.js";

/**
 * Accepted findings: a checked-in .smartmet-config-check.json at the root of a cluster
 * checkout lists findings that are intended, with the reason. They stay visible but do not fail
 * the check.
 *
 *   { "accepted": [ { "rule": "...", "path": "...", "contains": "...", "reason": "...", "by": "...", "date": "YYYY-MM-DD" } ] }
 *
 * `path` and `contains` are optional; `contains` matches a part of the message.
 */

export const ACCEPTED_FILE = ".smartmet-config-check.json";

export interface Acceptance {
  rule: string;
  path?: string;
  contains?: string;
  reason: string;
  by?: string;
  date?: string;
}

export interface AcceptedFinding extends Finding {
  accepted?: Acceptance;
}

export function readAccepted(root: string): Acceptance[] {
  const file = join(root, ACCEPTED_FILE);
  if (!existsSync(file)) return [];
  const data = JSON.parse(readFileSync(file, "utf8")) as { accepted?: Acceptance[] };
  return (data.accepted ?? []).filter((a) => a && typeof a.rule === "string" && typeof a.reason === "string");
}

/** Adds an acceptance to a cluster's file (created if needed); returns the new file text. */
export function addAccepted(root: string, acceptance: Acceptance): string {
  const file = join(root, ACCEPTED_FILE);
  const data = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { accepted?: Acceptance[] }) : {};
  const list = data.accepted ?? [];
  list.push(acceptance);
  data.accepted = list;
  const text = `${JSON.stringify(data, null, 2)}\n`;
  writeFileSync(file, text);
  return text;
}

function relativePath(f: Finding, root: string): string | undefined {
  if (!f.loc) return undefined;
  return f.loc.file.startsWith(`${root}/`) ? f.loc.file.slice(root.length + 1) : f.loc.file;
}

/** Marks the findings that a cluster's acceptances cover. */
export function markAccepted(findings: Finding[], roots: Record<string, string>): AcceptedFinding[] {
  const lists = new Map<string, Acceptance[]>();
  for (const [cluster, root] of Object.entries(roots)) {
    try {
      lists.set(cluster, readAccepted(root));
    } catch {
      lists.set(cluster, []);
    }
  }
  return findings.map((f) => {
    const root = roots[f.cluster] ?? "";
    const path = relativePath(f, root);
    const a = lists
      .get(f.cluster)
      ?.find((x) => x.rule === f.rule && (!x.path || x.path === path) && (!x.contains || f.message.includes(x.contains)));
    return a ? { ...f, accepted: a } : f;
  });
}
