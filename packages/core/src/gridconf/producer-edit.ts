import { existsSync, readFileSync } from "node:fs";
import type { Cluster, PathMapper } from "../cluster.js";
import { EditError, type TextEdit } from "../libconfig/edit.js";
import { Secret } from "../secrets.js";
import { parseEngineProducers, parseLoaderProducers } from "./producers.js";

/**
 * The two grid producer lists that must agree: the grid engine's (producers.csv, what it
 * serves and in which order) and the loaders' (radon2smartmet producerFile, what is loaded).
 * Adding or removing a producer edits both, as one change.
 */

export interface ProducerFiles {
  engine: string[];
  loader: string[];
}

/** The producer files named by a cluster's grid configurations. */
export function findProducerFiles(cluster: Cluster, mapper: PathMapper): ProducerFiles {
  const engine = new Set<string>();
  const loader = new Set<string>();
  for (const pf of cluster.files.values()) {
    if (!pf.grid) continue;
    for (const a of pf.grid.attributes) {
      if (!/\.producerFile$/i.test(a.name)) continue;
      let v: string | Secret;
      try {
        v = pf.grid.value(a);
      } catch {
        continue;
      }
      if (typeof v !== "string") continue;
      const file = existsSync(v) ? v : mapper.map(v)?.file;
      if (!file || !existsSync(file)) continue;
      if (/\.engine\.grid\./i.test(a.name)) engine.add(file);
      else if (/\.tools\./i.test(a.name)) loader.add(file);
    }
  }
  return { engine: [...engine].sort(), loader: [...loader].sort() };
}

export interface ProducerStatus {
  name: string;
  /** Geometries the engine serves the producer with, in file order. */
  geometries: string[];
  served: boolean;
  /** Used only to extend other producers' time series. */
  concatOnly: boolean;
  loaded: boolean;
}

export function producerStatus(files: ProducerFiles, read = (f: string) => readFileSync(f, "utf8")): ProducerStatus[] {
  const served = files.engine.flatMap((f) => parseEngineProducers(f, read(f))).filter((p) => !p.invalid);
  const loaded = new Set(files.loader.flatMap((f) => parseLoaderProducers(f, read(f))).map((p) => p.name));
  const names = new Set([...served.map((p) => p.name), ...loaded]);
  return [...names].sort().map((name) => {
    const s = served.filter((p) => p.name === name);
    return {
      name,
      geometries: [...new Set(s.filter((p) => p.primary).map((p) => p.geometry ?? ""))],
      served: s.length > 0,
      concatOnly: s.length > 0 && !s.some((p) => p.primary),
      loaded: loaded.has(name),
    };
  });
}

function appendLines(file: string, text: string, lines: string[]): TextEdit {
  const prefix = text.length === 0 || text.endsWith("\n") ? "" : "\n";
  return { file, start: text.length, end: text.length, text: `${prefix}${lines.join("\n")}\n` };
}

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;

/** Edits making a producer served (with geometries) and loaded (with loader fields). */
export function planAddProducer(
  files: ProducerFiles,
  name: string,
  geometries: string[],
  loaderFields: string,
  read = (f: string) => readFileSync(f, "utf8"),
): TextEdit[] {
  const n = name.trim().toUpperCase();
  if (!NAME.test(n)) throw new EditError(`${name} is not a producer name`);
  if (geometries.some((g) => !/^\d+$/.test(g))) throw new EditError("Geometry ids are numbers");
  if (!/^\d+(;\d+)*(;[^;\n]*)*$/.test(loaderFields)) throw new EditError("Loader fields look like 1;1;1");
  const status = producerStatus(files, read).find((p) => p.name === n);
  const edits: TextEdit[] = [];
  const missingGeometries = geometries.filter((g) => !status?.geometries.includes(g));
  if (missingGeometries.length > 0) {
    if (files.engine.length !== 1) throw new EditError("The cluster must have exactly one engine producer file");
    const f = files.engine[0];
    edits.push(appendLines(f, read(f), missingGeometries.map((g) => `${n}:${g}`)));
  }
  if (!status?.loaded) {
    if (files.loader.length === 0) throw new EditError("No loader producer file found");
    const f = files.loader[0];
    edits.push(appendLines(f, read(f), [`${n};${loaderFields}`]));
  }
  if (edits.length === 0) throw new EditError(`${n} is already served with these geometries and loaded`);
  return edits;
}

/** Edits removing a producer from both lists; refused if other producers extend into it. */
export function planRemoveProducer(files: ProducerFiles, name: string, read = (f: string) => readFileSync(f, "utf8")): TextEdit[] {
  const n = name.trim().toUpperCase();
  const edits: TextEdit[] = [];
  for (const f of files.engine) {
    const text = read(f);
    const refs = parseEngineProducers(f, text).filter((p) => p.name === n);
    if (refs.some((p) => !p.primary))
      throw new EditError(`${n} extends other producers' time series (line ${refs.find((p) => !p.primary)!.loc.line}); edit those lines first`);
    edits.push(...removeLines(f, text, new Set(refs.map((p) => p.loc.line))));
  }
  for (const f of files.loader) {
    const text = read(f);
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      if (line.startsWith("#")) return;
      const fields = line.split(";");
      const names = fields[0].split(",").map((x) => x.trim());
      if (!names.some((x) => x.toUpperCase() === n)) return;
      const start = lines.slice(0, i).reduce((a, l) => a + l.length + 1, 0);
      const rest = names.filter((x) => x.toUpperCase() !== n);
      if (rest.length === 0) edits.push({ file: f, start, end: Math.min(text.length, start + line.length + 1), text: "" });
      else edits.push({ file: f, start, end: start + fields[0].length, text: rest.join(",") });
    });
  }
  if (edits.length === 0) throw new EditError(`${n} is in neither list`);
  return edits;
}

function removeLines(file: string, text: string, lineNumbers: Set<number>): TextEdit[] {
  const out: TextEdit[] = [];
  let offset = 0;
  text.split("\n").forEach((line, i) => {
    if (lineNumbers.has(i + 1)) out.push({ file, start: offset, end: Math.min(text.length, offset + line.length + 1), text: "" });
    offset += line.length + 1;
  });
  return out;
}

/** Applies several edits of one file (non-overlapping), last first. */
export function applyEdits(text: string, edits: TextEdit[]): string {
  return [...edits].sort((a, b) => b.start - a.start).reduce((t, e) => t.slice(0, e.start) + e.text + t.slice(e.end), text);
}
