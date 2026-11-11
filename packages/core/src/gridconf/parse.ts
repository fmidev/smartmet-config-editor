import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { ParseError, type FileReader } from "../libconfig/parse.js";
import { Secret, hasEmbeddedSecret, isSecretName } from "../secrets.js";
import type { Loc } from "../types.js";

/**
 * The grid-files configuration format (grid-files ConfigurationFile): libconfig-like syntax read
 * as a flat list of dotted attribute names, with @include, @ifdef/@ifndef/@else/@endif, @remove,
 * @print, @throw, %(DIR) and %(VAR) expanded while reading, and $(VAR) expanded when a value is
 * used. This follows the C++ reader word for word, including its quirks (no nested conditionals).
 */

export interface Attribute {
  name: string;
  /** The raw value: quoted strings keep their quotes, as in the C++ reader. */
  value: string | Secret;
  loc: Loc;
}

export interface GridDocument {
  file: string;
  attributes: Attribute[];
  /** Every file read, the main file first. */
  files: string[];
  /** Every @include with its resolved target. */
  includes: Array<{ target: string; loc: Loc }>;
}

interface Word {
  text: string;
  loc: Loc;
}

const SEPARATORS = new Set([",", ":", "=", "(", ")", "[", "]", "{", "}"]);

/** Splits a file into words as removeComments + getWords do. */
function words(file: string, text: string): Word[] {
  // Pass 1: strip comments, pad separators, track positions.
  const chars: Array<{ c: string; line: number }> = [];
  let line = 1;
  let inString = false;
  let stringLine = 0;
  let a = 0;
  const push = (c: string, l: number) => chars.push({ c, line: l });
  while (a < text.length) {
    const c = text[a];
    if (c === '"' && (a === 0 || text[a - 1] !== "\\")) {
      inString = !inString;
      if (inString) stringLine = line;
    }
    if (inString && c === "\n")
      throw new ParseError("The string does not have the end delimiter!", { file, line: stringLine });
    if (inString) {
      push(c, line);
      a++;
      continue;
    }
    if (c === "#") {
      while (a < text.length && text[a] !== "\n") a++;
      if (a >= text.length) break;
      // the newline itself is copied below
    }
    if (text[a] === "/" && text[a + 1] === "/") {
      while (a < text.length && text[a] !== "\n") a++;
      if (a < text.length) {
        a++;
        line++;
      }
      continue;
    }
    if (text[a] === "/" && text[a + 1] === "*") {
      while (a < text.length && (a <= 0 || text[a - 1] !== "*" || text[a] !== "/")) {
        if (text[a] === "\n") line++;
        a++;
      }
      if (a < text.length) a++;
      continue;
    }
    const ch = text[a];
    if (ch === ";") push(" ", line);
    else if (SEPARATORS.has(ch)) {
      push(" ", line);
      push(ch, line);
      push(" ", line);
    } else push(ch, line);
    if (ch === "\n") line++;
    a++;
  }

  // Pass 2: whitespace-separated words, quotes protect whitespace.
  const result: Word[] = [];
  let buf = "";
  let bufLine = 0;
  let quoted = false;
  for (const { c, line: l } of chars) {
    if (c === '"') quoted = !quoted;
    if (!quoted && c <= " ") {
      if (buf) result.push({ text: buf, loc: { file, line: bufLine } });
      buf = "";
    } else {
      if (!buf) bufLine = l;
      buf += c;
    }
  }
  if (buf) result.push({ text: buf, loc: { file, line: bufLine } });
  return result;
}

export function unquote(value: string): string {
  const v = value.trim();
  return v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v;
}

class Reader {
  readonly attributes: Attribute[] = [];
  readonly files: string[] = [];
  readonly includes: Array<{ target: string; loc: Loc }> = [];
  private readonly included = new Set<string>();
  private currentFile = "";

  constructor(
    private readonly env: Record<string, string | undefined>,
    private readonly read: FileReader,
  ) {}

  private find(name: string): Attribute | undefined {
    const lower = name.toLowerCase();
    return this.attributes.find((a) => a.name.toLowerCase() === lower);
  }

  private set(name: string, value: string, loc: Loc): void {
    const last = name.split(".").at(-1);
    const stored = isSecretName(last) || hasEmbeddedSecret(value) ? new Secret(value) : value;
    const existing = this.find(name);
    if (existing) {
      existing.value = stored;
      existing.loc = loc;
    } else this.attributes.push({ name, value: stored, loc });
  }

  private variable(name: string, loc: Loc): string {
    const attr = this.find(name);
    if (attr) {
      if (attr.value instanceof Secret) throw new ParseError(`Variable ${name} is a secret`, loc);
      // getAttributeValue strips the quotes of the variable's own value
      return unquote(this.expand(attr.value, loc));
    }
    const env = this.env[name];
    if (env !== undefined) return env;
    throw new ParseError(`Unknown variable name! (${name})`, loc, "unknown-variable", name);
  }

  /** parseValue: $(VAR) from attributes or the environment. */
  expand(value: string, loc: Loc): string {
    return replaceVars(value, "$(", (v) => this.variable(v, loc), loc);
  }

  /** parseConstValue: %(DIR) and %(VAR) while reading. */
  private constValue(value: string, loc: Loc): string {
    return replaceVars(value, "%(", (v) => (v === "DIR" ? dirname(this.currentFile) : this.variable(v, loc)), loc);
  }

  readFile(file: string): void {
    let text: string;
    try {
      text = this.read(file);
    } catch {
      throw new ParseError("Cannot open the configuration file!", { file, line: 1 });
    }
    const previous = this.currentFile;
    this.currentFile = file;
    this.files.push(file);
    const w = words(file, text);
    let pos = 0;
    while (pos < w.length) pos = this.readAttribute(w, pos, "", -1);
    this.currentFile = previous;
  }

  private readAttribute(w: Word[], pos: number, path: string, index: number): number {
    const word = w[pos].text;
    const has = pos + 1 < w.length;
    if (has && word === "@include") {
      let name = unquote(this.expand(this.constValue(w[pos + 1].text, w[pos].loc), w[pos].loc));
      if (name.trim() === "") throw new ParseError("No include file defined!", w[pos].loc);
      if (!name.startsWith("/")) name = `${dirname(this.currentFile)}/${name}`;
      this.includes.push({ target: name, loc: w[pos].loc });
      if (!this.included.has(name)) {
        this.included.add(name);
        try {
          this.readFile(name);
        } catch (e) {
          if (e instanceof ParseError && e.loc.file === name && e.message.startsWith("Cannot open"))
            throw new ParseError(`Cannot open the configuration file! (${name})`, w[pos].loc);
          throw e;
        }
      }
      return pos + 2;
    }
    if (has && word === "@remove") {
      const pattern = unquote(this.expand(w[pos + 1].text, w[pos].loc));
      const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i");
      for (let i = this.attributes.length - 1; i >= 0; i--) if (re.test(this.attributes[i].name)) this.attributes.splice(i, 1);
      return pos + 2;
    }
    if (has && word === "@print") return pos + 2;
    if (has && word === "@location") return pos + 1;
    if (has && word === "@throw") throw new ParseError(unquote(w[pos + 1].text), w[pos].loc);
    if (has && (word === "@ifdef" || word === "@ifndef")) return this.conditional(w, pos, word === "@ifndef");
    if (word === "@endif" || word === "@else" || word === "@ignore") return pos + 1;
    if (has && (w[pos + 1].text === ":" || w[pos + 1].text === "=")) {
      let newPath = path.trim() ? `${path}.${word}` : word;
      if (index >= 0) newPath = `${newPath}.${index}`;
      return this.readValue(w, pos + 2, newPath);
    }
    if (has) throw new ParseError("Expected ':' or '=' character!", w[pos + 1].loc);
    throw new ParseError("Invalid attribute definition!", w[pos].loc);
  }

  private conditional(w: Word[], pos: number, ifndef: boolean): number {
    const start = w[pos];
    const name = this.expand(w[pos + 1].text, start.loc);
    const defined = this.find(name) !== undefined || this.env[name] !== undefined;
    pos++;
    if (defined === ifndef) {
      while (pos < w.length && w[pos].text !== "@endif" && w[pos].text !== "@else") pos++;
      if (pos >= w.length)
        throw new ParseError(`Expected '@endif' or '@else' for '${start.text}'!`, start.loc);
      return pos + 1;
    }
    // The section is used: an @else part up to the next @endif is skipped.
    let p = pos;
    while (p < w.length && w[p].text !== "@endif" && w[p].text !== "@else") p++;
    if (p < w.length && w[p].text === "@else") {
      while (p < w.length && w[p].text !== "@endif") {
        w[p] = { ...w[p], text: "@ignore" };
        p++;
      }
    }
    return pos + 1;
  }

  private readValue(w: Word[], pos: number, path: string): number {
    if (pos >= w.length) return pos;
    const t = w[pos].text;
    if (pos + 3 < w.length && (t === "$" || t === "%") && w[pos + 1].text === "(" && w[pos + 3].text === ")") {
      const v = `${t}(${w[pos + 2].text})`;
      this.attributes.push({ name: path, value: t === "%" ? this.constValue(v, w[pos].loc) : v, loc: w[pos].loc });
      return pos + 4;
    }
    if (t === "{") {
      const start = pos++;
      while (pos < w.length && w[pos].text !== "}") pos = this.readAttribute(w, pos, path, -1);
      if (pos >= w.length) throw new ParseError("Cannot find the end char '}' for the structure!", w[start].loc);
      return pos + 1;
    }
    if (t === "(") {
      this.attributes.push({ name: `${path}()`, value: "", loc: w[pos].loc });
      const start = pos++;
      let index = 0;
      while (pos < w.length && w[pos].text !== ")") {
        pos = this.readAttribute(w, pos, path, index++);
        if (pos >= w.length || (w[pos].text !== "," && w[pos].text !== ")"))
          throw new ParseError("Expected end char ')' for the list!", w[start].loc);
        while (pos < w.length && w[pos].text === ",") pos++;
      }
      if (pos >= w.length) throw new ParseError("Cannot find the end char ')' for the list!", w[start].loc);
      return pos + 1;
    }
    if (t === "[") {
      let index = 0;
      if (!this.find(`${path}[]`)) this.attributes.push({ name: `${path}[]`, value: "", loc: w[pos].loc });
      else while (this.find(`${path}.${index}`)) index++;
      const start = pos++;
      while (pos < w.length && w[pos].text !== "]") {
        pos = this.readValue(w, pos, `${path}.${index++}`);
        if (pos >= w.length || (w[pos].text !== "," && w[pos].text !== "]"))
          throw new ParseError("Expected end char ']' for the array!", w[start].loc);
        while (pos < w.length && w[pos].text === ",") pos++;
      }
      if (pos >= w.length) throw new ParseError("Cannot find the end char ']' for the array!", w[start].loc);
      return pos + 1;
    }
    this.set(path, this.constValue(t, w[pos].loc), w[pos].loc);
    return pos + 1;
  }
}

function replaceVars(value: string, opener: string, resolve: (name: string) => string, loc: Loc): string {
  let val = value;
  for (;;) {
    const p1 = val.indexOf(opener);
    if (p1 < 0) return val;
    const p2 = val.indexOf(")", p1 + 1);
    if (p2 < 0) throw new ParseError("Expecting the character ')' at the end of the variable name!", loc);
    val = val.slice(0, p1) + resolve(val.slice(p1 + 2, p2)) + val.slice(p2 + 1);
  }
}

/** A parsed grid-files configuration with value access. */
export class GridConfig implements GridDocument {
  constructor(
    readonly file: string,
    readonly attributes: Attribute[],
    readonly files: string[],
    readonly includes: Array<{ target: string; loc: Loc }>,
    private readonly reader: Reader,
  ) {}

  /** The attribute with this name (case-insensitive), as getAttributeValue finds it. */
  get(name: string): Attribute | undefined {
    const lower = name.toLowerCase();
    return this.attributes.find((a) => a.name.toLowerCase() === lower);
  }

  /** The expanded, unquoted string value; throws ParseError for unknown variables. */
  value(attr: Attribute): string | Secret {
    if (attr.value instanceof Secret) return attr.value;
    return unquote(this.reader.expand(attr.value, attr.loc));
  }
}

export function parseGridConfig(
  file: string,
  options: { env?: Record<string, string | undefined>; read?: FileReader } = {},
): GridConfig {
  const reader = new Reader(options.env ?? {}, options.read ?? ((f) => readFileSync(f, "utf8")));
  reader.readFile(file);
  return new GridConfig(file, reader.attributes, reader.files, reader.includes, reader);
}
