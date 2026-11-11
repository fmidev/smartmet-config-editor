import { readFileSync } from "node:fs";
import { relative } from "node:path";
import type { Cluster } from "./cluster.js";
import { parseEngineProducers } from "./gridconf/producers.js";
import { hostLookup } from "./libconfig/spine.js";
import { lookup, type Value } from "./libconfig/tree.js";
import type { Finding, Level, Loc } from "./types.js";

/**
 * Checks against running servers: what each backend host has actually loaded, compared with its
 * configuration. Only public, read-only admin requests are made, one host at a time.
 */

export interface LiveOptions {
  /** URL of a host's server; "{host}" and "{port}" are replaced. Default http://{host}:{port}. */
  urlTemplate?: string;
  /** Only these hosts (default: every backend host). */
  hosts?: string[];
  timeoutMs?: number;
  /** Replaceable for tests. */
  fetch?: (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
}

type Row = Record<string, unknown>;

async function adminTable(base: string, what: string, opts: LiveOptions): Promise<Row[]> {
  const doFetch = opts.fetch ?? ((u, i) => fetch(u, i));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 10000);
  try {
    const r = await doFetch(`${base}/admin?what=${what}&format=json`, { signal: controller.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    if (!Array.isArray(data)) throw new Error("not a table");
    return data as Row[];
  } finally {
    clearTimeout(timer);
  }
}

function column(rows: Row[], pattern: RegExp): string | undefined {
  const keys = new Set(rows.flatMap((r) => Object.keys(r)));
  return [...keys].find((k) => pattern.test(k));
}

function strings(v: Value | undefined): string[] {
  if (!v || (v.kind !== "array" && v.kind !== "list")) return [];
  return v.items.flatMap((i) => (i.kind === "scalar" && typeof i.value === "string" ? [i.value] : []));
}

export async function liveCheck(cluster: Cluster, opts: LiveOptions = {}): Promise<Finding[]> {
  const findings: Finding[] = [];
  const name = cluster.spec.name;
  const emit = (rule: string, level: Level, message: string, host: string, loc: Loc | undefined, detail: string) =>
    findings.push({
      rule,
      level,
      message,
      loc,
      cluster: name,
      hosts: [host],
      key: `${rule}|${loc ? relative(cluster.root, loc.file) : ""}|${detail}`,
    });

  for (const role of cluster.roles) {
    for (const [host, { file, modules }] of role.perHost) {
      if (!host || (opts.hosts && !opts.hosts.includes(host))) continue;
      const enabled = (id: string) => modules.find((m) => `${m.section}.${m.name}` === id && !m.disabled);
      const qd = enabled("engines.querydata");
      const grid = enabled("engines.grid");
      if (!qd && !grid) continue; // not a backend with data engines
      const portValue = file.libconfig ? hostLookup(file.libconfig.root, host, "port") : undefined;
      const port = portValue?.kind === "scalar" ? String(portValue.value) : "8080";
      const base = (opts.urlTemplate ?? "http://{host}:{port}").replace("{host}", host).replace("{port}", port);

      if (qd?.configfile) {
        const pf = cluster.files.get(qd.configfile);
        const configured = pf?.libconfig ? strings(lookup(pf.libconfig.root, "producers")) : [];
        const listLoc = pf?.libconfig ? lookup(pf.libconfig.root, "producers")?.loc : undefined;
        try {
          const rows = await adminTable(base, "producers", opts);
          const prodCol = column(rows, /^producer$/i);
          const filesCol = column(rows, /numberofloadedfiles/i);
          const loaded = new Map(rows.map((r) => [String(r[prodCol ?? "Producer"] ?? ""), Number(r[filesCol ?? ""] ?? NaN)]));
          for (const p of configured) {
            const groupLoc = pf?.libconfig ? lookup(pf.libconfig.root, p)?.loc ?? listLoc : listLoc;
            if (!loaded.has(p))
              emit("live-producer-missing", "warning", `querydata producer ${p} is configured but ${host} does not have it`, host, groupLoc, p);
            else if (loaded.get(p) === 0)
              emit("live-producer-no-data", "warning", `querydata producer ${p} has no files loaded on ${host}: check its directory and pattern`, host, groupLoc, p);
          }
        } catch (e) {
          emit("live-unreachable", "notice", `${host}: ${base}/admin?what=producers failed: ${(e as Error).message}`, host, undefined, `${host}|producers`);
        }
      }

      if (grid?.configfile) {
        const pf = cluster.files.get(grid.configfile);
        const attr = pf?.grid?.attributes.find((a) => /\.engine\.grid\..*producerFile$/i.test(a.name));
        let served: ReturnType<typeof parseEngineProducers> = [];
        if (pf?.grid && attr) {
          try {
            const f = pf.grid.value(attr);
            if (typeof f === "string") served = parseEngineProducers(f, readFileSync(f, "utf8"));
          } catch {
            // reported by the static checks
          }
        }
        try {
          const rows = await adminTable(base, "gridproducers", opts);
          const nameCol = column(rows, /^(producer)?name$/i) ?? column(rows, /name/i);
          const genCol = column(rows, /numofgenerations/i);
          // A producer the content server knows but without generations has no data.
          const inContent = new Set(
            rows
              .filter((r) => !genCol || Number(r[genCol] ?? 0) > 0)
              .map((r) => String(r[nameCol ?? ""] ?? "").toUpperCase())
              .filter(Boolean),
          );
          const seen = new Set<string>();
          for (const p of served) {
            if (seen.has(p.name)) continue;
            seen.add(p.name);
            if (!inContent.has(p.name))
              emit("live-grid-producer-no-content", "warning", `grid producer ${p.name} is served but the content server on ${host} has no such producer`, host, p.loc, p.name);
          }
          for (const p of inContent)
            if (!seen.has(p))
              emit("live-grid-producer-unserved", "notice", `the content server on ${host} has grid producer ${p}, which the engine's producer list does not serve`, host, undefined, p);
        } catch (e) {
          emit("live-unreachable", "notice", `${host}: ${base}/admin?what=gridproducers failed: ${(e as Error).message}`, host, undefined, `${host}|gridproducers`);
        }
      }
    }
  }
  return findings;
}
