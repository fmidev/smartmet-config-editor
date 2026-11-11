import { relative } from "node:path";
import type { Acceptance } from "./accepted.js";
import type { Finding, Level } from "./types.js";

const ORDER: Record<Level, number> = { error: 0, warning: 1, notice: 2 };

/** A finding with the other clusters that have the same issue. */
export interface ReportedFinding extends Finding {
  /** Relative file path. */
  path?: string;
  alsoIn: string[];
  accepted?: Acceptance;
}

/** Adds relative paths and cross-cluster matches, and sorts by level, cluster, file and line. */
export function prepare(findings: Finding[], roots: Record<string, string>): ReportedFinding[] {
  const clustersByKey = new Map<string, Set<string>>();
  for (const f of findings) {
    const set = clustersByKey.get(f.key) ?? new Set<string>();
    set.add(f.cluster);
    clustersByKey.set(f.key, set);
  }
  return findings
    .map((f) => ({
      ...f,
      path: f.loc ? relative(roots[f.cluster] ?? "", f.loc.file) : undefined,
      alsoIn: [...(clustersByKey.get(f.key) ?? [])].filter((c) => c !== f.cluster).sort(),
    }))
    .sort(
      (a, b) =>
        ORDER[a.level] - ORDER[b.level] ||
        a.cluster.localeCompare(b.cluster) ||
        (a.path ?? "").localeCompare(b.path ?? "") ||
        (a.loc?.line ?? 0) - (b.loc?.line ?? 0) ||
        a.message.localeCompare(b.message),
    );
}

/** Plain text, one finding per line, compiler style. */
export function formatText(findings: ReportedFinding[]): string {
  const lines = findings.map((f) => {
    const where = f.path ? `${f.cluster}/${f.path}:${f.loc?.line ?? 0}` : f.cluster;
    const hosts = f.hosts?.length ? ` [hosts: ${f.hosts.join(", ")}]` : "";
    const also = f.alsoIn.length ? ` (also in ${f.alsoIn.join(", ")})` : "";
    const ok = f.accepted ? ` [accepted: ${f.accepted.reason}]` : "";
    return `${where}: ${f.level} [${f.rule}] ${f.message}${hosts}${also}${ok}`;
  });
  const count = (l: Level) => findings.filter((f) => f.level === l && !f.accepted).length;
  const accepted = findings.filter((f) => f.accepted).length;
  lines.push(`${count("error")} error(s), ${count("warning")} warning(s), ${count("notice")} notice(s)${accepted ? `, ${accepted} accepted` : ""}`);
  return lines.join("\n");
}

/** JSON for CI and the editor. */
export function formatJson(findings: ReportedFinding[]): string {
  return JSON.stringify(
    findings.map(({ key: _key, loc, ...f }) => ({ ...f, line: loc?.line })),
    null,
    2,
  );
}
