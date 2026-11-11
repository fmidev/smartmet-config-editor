import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Cluster, PathMapper } from "../cluster.js";
import { Secret } from "../secrets.js";
import { parseParameterDefinitions, type ParameterDefinitions } from "./mappings.js";

/** Files named by array attributes of a cluster's grid configurations, resolved into the checkout. */
function listedFiles(cluster: Cluster, mapper: PathMapper, pattern: RegExp): string[] {
  const out: string[] = [];
  for (const pf of cluster.files.values()) {
    if (!pf.grid) continue;
    for (const a of pf.grid.attributes) {
      if (!pattern.test(a.name)) continue;
      let v: string | Secret;
      try {
        v = pf.grid.value(a);
      } catch {
        continue;
      }
      if (typeof v !== "string" || !v) continue;
      const file = existsSync(v) ? v : mapper.map(v)?.file;
      if (file && existsSync(file) && !out.includes(resolve(file))) out.push(resolve(file));
    }
  }
  return out;
}

/** The grid engine's parameter mapping files, in the order the engine reads them. */
export function findMappingFiles(cluster: Cluster, mapper: PathMapper): string[] {
  return listedFiles(cluster, mapper, /^smartmet\.engine\.grid\.query-server\.mappingFiles\.\d+$/i);
}

/** The grid-files FMI parameter definitions of the cluster (interpolation methods by name). */
export function findParameterDefinitions(cluster: Cluster, mapper: PathMapper): ParameterDefinitions | undefined {
  const files = listedFiles(cluster, mapper, /^smartmet\.library\.grid-files\.fmi\.parameterDef\.\d+$/i);
  return files.length ? parseParameterDefinitions(files.map((f) => readFileSync(f, "utf8"))) : undefined;
}

/** The mapping file an auto file type (fmi, newbase, netCdf) belongs to: mapping_<type>.csv. */
export function mappingFileForType(files: string[], type: string): string | undefined {
  const re = new RegExp(`(^|/)mapping_${type}\\.csv$`, "i");
  return files.find((f) => re.test(f));
}
