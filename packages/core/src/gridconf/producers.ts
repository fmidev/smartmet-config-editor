import type { Loc } from "../types.js";

/** A producer named in a producer list file. */
export interface ProducerRef {
  /** Upper case, as the readers compare names. */
  name: string;
  loc: Loc;
  /** Engine list: the geometry id; absent in loader lists. */
  geometry?: string;
  /** Engine list: true for the first producer of a line, false for concatenation producers. */
  primary?: boolean;
  /** Engine list: not PRODUCER:GEOMETRY, so the query server ignores it. */
  invalid?: boolean;
}

function lines(text: string): Array<[string, number]> {
  return text
    .split("\n")
    .map((l, i) => [l.replace(/\r$/, ""), i + 1] as [string, number])
    .filter(([l]) => !l.startsWith("#") && l.trim() !== "");
}

/**
 * Grid engine producer file (producers.csv): `Producer:Geometry[;ConcatProducer:Geometry]...`.
 * The first pair is served; the others complete its time series.
 */
export function parseEngineProducers(file: string, text: string): ProducerRef[] {
  const result: ProducerRef[] = [];
  for (const [l, line] of lines(text)) {
    l.split("#")[0].split(";").forEach((field, i) => {
      const f = field.trim();
      if (!f) return;
      const parts = f.split(":");
      // grid-content's query server ignores anything but exactly PRODUCER:GEOMETRY
      const invalid = parts.length !== 2 || !parts[0] || !parts[1];
      result.push({ name: parts[0].toUpperCase(), geometry: parts[1], primary: i === 0, loc: { file, line }, invalid: invalid || undefined });
    });
  }
  return result;
}

/**
 * Loader producer file (radon2smartmet producerFile): `Name[,Name...];e;f;i;...`. Every name in
 * the first field is loaded.
 */
export function parseLoaderProducers(file: string, text: string): ProducerRef[] {
  const result: ProducerRef[] = [];
  for (const [l, line] of lines(text)) {
    for (const name of l.split(";")[0].split(",")) {
      const n = name.trim();
      if (n) result.push({ name: n.toUpperCase(), loc: { file, line } });
    }
  }
  return result;
}
