import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Secret, hasEmbeddedSecret, isSecretName } from "../secrets.js";
import type { Loc } from "../types.js";
import type { ArrayValue, Comment, Document, Group, List, Scalar, ScalarType, Setting, Value } from "./tree.js";

/**
 * A libconfig 1.7 parser that follows the C library's grammar, error messages and include rules
 * (relative includes resolve against the include directory, which spine sets to the directory of
 * the main file). Secret values are redacted while parsing.
 */

/** Thrown inside the scanner after an included file stopped with an error token. */
class StopLexing extends Error {}

export class ParseError extends Error {
  constructor(
    message: string,
    readonly loc: Loc,
    /** "unknown-variable" when the failure is a variable missing from the environment. */
    readonly code?: string,
    /** The variable name for "unknown-variable". */
    readonly detail?: string,
  ) {
    super(message);
  }
}

/** An @include and the file it named, as resolved. */
export interface Include {
  target: string;
  loc: Loc;
}

type TokenKind = "name" | "string" | "int" | "int64" | "float" | "bool" | "punct" | "eof" | "error";

interface Token {
  kind: TokenKind;
  text: string;
  value?: number | boolean | string;
  loc: Loc;
  start: number;
  end: number;
}

const MAX_INCLUDE_DEPTH = 10;

/** Reads a file; tests replace this to parse from memory. */
export type FileReader = (file: string) => string;

const defaultReader: FileReader = (file) => readFileSync(file, "utf8");

interface LexState {
  tokens: Token[];
  comments: Comment[];
  files: string[];
  includes: Include[];
}

const FLOAT_RE = /[-+]?(?:[0-9]*\.[0-9]*(?:[eE][-+]?[0-9]+)?|[0-9]+(?:\.[0-9]*)?[eE][-+]?[0-9]+)/y;
const INT64_RE = /[-+]?[0-9]+LL?/y;
const HEX64_RE = /0[Xx][0-9A-Fa-f]+LL?/y;
const HEX_RE = /0[Xx][0-9A-Fa-f]+/y;
const INT_RE = /[-+]?[0-9]+/y;
const NAME_RE = /[A-Za-z*][-A-Za-z0-9_*]*/y;
const INCLUDE_RE = /[ \t]*@include[ \t]+"((?:[^"\\]|\\.)*)"/y;

function matchAt(re: RegExp, text: string, pos: number): string | undefined {
  re.lastIndex = pos;
  const m = re.exec(text);
  return m ? m[0] : undefined;
}

function unescape(body: string, loc: Loc): string {
  return body.replace(/\\(x[0-9A-Fa-f]{2}|.)/g, (_, e: string) => {
    switch (e[0]) {
      case "\\":
        return "\\";
      case '"':
        return '"';
      case "f":
        return "\f";
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      case "x":
        return String.fromCharCode(parseInt(e.slice(1), 16));
      default:
        return `\\${e}`; // libconfig keeps unknown escapes as they are
    }
  });
}

/**
 * Tokenizes a file and its includes. libconfig scans lazily, so a scanner error only matters if the
 * parser gets that far: it becomes an error token where it happened, and scanning stops.
 */
function lex(file: string, includeDir: string, read: FileReader, state: LexState, depth: number): boolean {
  try {
    lexFile(file, includeDir, read, state, depth);
    return true;
  } catch (e) {
    if (e instanceof StopLexing) return false;
    if (!(e instanceof ParseError)) throw e;
    if (depth === 0 && e.message === "cannot open file") throw e;
    state.tokens.push({ kind: "error", text: e.message, loc: e.loc, start: 0, end: 0 });
    return false;
  }
}

function lexFile(file: string, includeDir: string, read: FileReader, state: LexState, depth: number): void {
  let text: string;
  try {
    text = read(file);
  } catch {
    throw new ParseError("cannot open file", { file, line: 1 });
  }
  state.files.push(file);
  let pos = 0;
  let line = 1;
  let lineStart = true; // only whitespace so far on this line
  let codeOnLine = false;
  const loc = (): Loc => ({ file, line });

  while (pos < text.length) {
    const c = text[pos];
    if (c === "\n") {
      line++;
      pos++;
      lineStart = true;
      codeOnLine = false;
      continue;
    }
    if (lineStart) {
      const inc = matchAt(INCLUDE_RE, text, pos);
      if (inc !== undefined) {
        const name = unescape(/"((?:[^"\\]|\\.)*)"/.exec(inc)![1], loc());
        if (depth + 1 > MAX_INCLUDE_DEPTH) throw new ParseError("include file nesting too deep", loc());
        const target = isAbsolute(name) ? name : join(includeDir, name);
        state.includes.push({ target, loc: loc() });
        try {
          read(target);
        } catch {
          throw new ParseError("cannot open include file", loc());
        }
        if (!lex(target, includeDir, read, state, depth + 1)) throw new StopLexing();
        pos += inc.length;
        continue;
      }
    }
    if (c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v") {
      pos++;
      continue;
    }
    lineStart = false;
    if (c === "#" || (c === "/" && text[pos + 1] === "/")) {
      const end = text.indexOf("\n", pos);
      const stop = end < 0 ? text.length : end;
      state.comments.push({ text: text.slice(pos, stop), loc: loc(), trailing: codeOnLine });
      pos = stop;
      continue;
    }
    if (c === "/" && text[pos + 1] === "*") {
      const end = text.indexOf("*/", pos + 2);
      if (end < 0) throw new ParseError("syntax error", loc());
      const body = text.slice(pos, end + 2);
      state.comments.push({ text: body, loc: loc(), trailing: codeOnLine });
      line += body.split("\n").length - 1;
      pos = end + 2;
      continue;
    }
    codeOnLine = true;
    if (c === '"') {
      const start = loc();
      let end = pos + 1;
      while (end < text.length && text[end] !== '"') {
        if (text[end] === "\\") end++;
        if (text[end] === "\n") line++;
        end++;
      }
      if (end >= text.length) throw new ParseError("syntax error", start);
      const value = unescape(text.slice(pos + 1, end), start);
      state.tokens.push({ kind: "string", text: text.slice(pos, end + 1), value, loc: start, start: pos, end: end + 1 });
      pos = end + 1;
      continue;
    }
    if ("{}[]()=:;,".includes(c)) {
      state.tokens.push({ kind: "punct", text: c, loc: loc(), start: pos, end: pos + 1 });
      pos++;
      continue;
    }
    // Numbers: the longest match wins, as in flex.
    const candidates: Array<[TokenKind, string | undefined]> = [
      ["float", matchAt(FLOAT_RE, text, pos)],
      ["int64", matchAt(HEX64_RE, text, pos)],
      ["int", matchAt(HEX_RE, text, pos)],
      ["int64", matchAt(INT64_RE, text, pos)],
      ["int", matchAt(INT_RE, text, pos)],
    ];
    let best: [TokenKind, string] | undefined;
    for (const [kind, m] of candidates) {
      if (m !== undefined && m !== "." && m !== "+." && m !== "-." && (!best || m.length > best[1].length))
        best = [kind, m];
    }
    const name = matchAt(NAME_RE, text, pos);
    if (best && (!name || best[1].length >= name.length)) {
      const [kind, t] = best;
      let value: number;
      if (kind === "float") value = Number(t);
      else if (/^0[xX]/.test(t)) value = parseInt(t.replace(/L+$/, ""), 16);
      else value = Number(t.replace(/L+$/, ""));
      let k = kind;
      if (k === "int" && (value > 2147483647 || value < -2147483648)) k = "int64";
      state.tokens.push({ kind: k, text: t, value, loc: loc(), start: pos, end: pos + t.length });
      pos += t.length;
      continue;
    }
    if (name) {
      if (/^true$/i.test(name) || /^false$/i.test(name))
        state.tokens.push({ kind: "bool", text: name, value: /^true$/i.test(name), loc: loc(), start: pos, end: pos + name.length });
      else state.tokens.push({ kind: "name", text: name, loc: loc(), start: pos, end: pos + name.length });
      pos += name.length;
      continue;
    }
    throw new ParseError("syntax error", loc());
  }
}

class Parser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    const t = this.tokens[this.pos];
    if (t.kind === "error") throw new ParseError(t.text, t.loc);
    return t;
  }

  private next(): Token {
    const t = this.tokens[this.pos];
    if (t.kind === "error") throw new ParseError(t.text, t.loc);
    this.pos++;
    return t;
  }

  private isPunct(text: string): boolean {
    const t = this.peek();
    return t.kind === "punct" && t.text === text;
  }

  private expect(text: string): Token {
    const t = this.next();
    if (t.kind !== "punct" || t.text !== text) throw new ParseError("syntax error", t.loc);
    return t;
  }

  /** libconfig accepts any number of commas between list and array elements. */
  private skipCommas(): boolean {
    let any = false;
    while (this.isPunct(",")) {
      this.next();
      any = true;
    }
    return any;
  }

  parseRoot(loc: Loc): Group {
    const root: Group = { kind: "group", members: [], loc };
    this.parseSettings(root, false);
    const t = this.peek();
    if (t.kind !== "eof") throw new ParseError("syntax error", t.loc);
    return root;
  }

  private parseSettings(group: Group, inherited: boolean): void {
    while (this.peek().kind === "name") {
      const nameToken = this.next();
      const sep = this.next();
      if (sep.kind !== "punct" || (sep.text !== "=" && sep.text !== ":"))
        throw new ParseError("syntax error", sep.loc);
      const secret = inherited || isSecretName(nameToken.text);
      const value = this.parseValue(secret);
      if (group.members.some((m) => m.name === nameToken.text))
        throw new ParseError("duplicate setting name", nameToken.loc);
      const setting: Setting = { name: nameToken.text, value, loc: nameToken.loc, range: { start: nameToken.start, end: value.range!.end } };
      group.members.push(setting);
      if (this.isPunct(";") || this.isPunct(",")) setting.range!.end = this.next().end;
    }
  }

  private parseValue(secret: boolean): Value {
    const t = this.peek();
    if (t.kind === "punct") {
      if (t.text === "{") {
        this.next();
        const group: Group = { kind: "group", members: [], loc: t.loc };
        this.parseSettings(group, secret);
        group.range = { start: t.start, end: this.expect("}").end };
        return group;
      }
      if (t.text === "(") {
        this.next();
        const list: List = { kind: "list", items: [], loc: t.loc };
        while (!this.isPunct(")")) {
          const item = this.parseValue(secret);
          if (item.kind === "scalar" && item.type === "string") item.libconfigLine = this.peek().loc.line;
          list.items.push(item);
          if (!this.skipCommas()) break;
        }
        list.range = { start: t.start, end: this.expect(")").end };
        return list;
      }
      if (t.text === "[") {
        this.next();
        const array: ArrayValue = { kind: "array", items: [], loc: t.loc };
        while (!this.isPunct("]")) {
          const item = this.parseScalar(secret);
          const first = array.items[0];
          if (first && family(first.type) !== family(item.type))
            throw new ParseError("mismatched element type in array", item.loc);
          if (item.type === "string") item.libconfigLine = this.peek().loc.line;
          array.items.push(item);
          if (!this.skipCommas()) break;
        }
        array.range = { start: t.start, end: this.expect("]").end };
        return array;
      }
    }
    return this.parseScalar(secret);
  }

  private parseScalar(secret: boolean): Scalar {
    const t = this.next();
    switch (t.kind) {
      case "string": {
        let value = t.value as string;
        let end = t.end;
        while (this.peek().kind === "string") {
          const piece = this.next();
          value += piece.value as string;
          end = piece.end;
        }
        const redacted = secret || hasEmbeddedSecret(value) ? new Secret(value) : value;
        return { kind: "scalar", type: "string", value: redacted, loc: t.loc, range: { start: t.start, end } };
      }
      case "int":
      case "int64":
      case "float":
      case "bool":
        return { kind: "scalar", type: t.kind as ScalarType, value: t.value as number | boolean, loc: t.loc, range: { start: t.start, end: t.end } };
      default:
        throw new ParseError("syntax error", t.loc);
    }
  }
}

function family(type: ScalarType): string {
  return type === "int64" ? "int" : type;
}

/**
 * Parses a libconfig file. `includeDir` defaults to the directory of the file, as spine's
 * ConfigBase and Reactor set it.
 */
export function parseLibconfig(file: string, options: { includeDir?: string; read?: FileReader } = {}): Document {
  const read = options.read ?? defaultReader;
  const includeDir = options.includeDir ?? file.replace(/\/[^/]*$/, "");
  const state: LexState = { tokens: [], comments: [], files: [], includes: [] };
  lex(file, includeDir, read, state, 0);
  const lastLoc = state.tokens.at(-1)?.loc ?? { file, line: 1 };
  state.tokens.push({ kind: "eof", text: "", loc: lastLoc, start: 0, end: 0 });
  const root = new Parser(state.tokens).parseRoot({ file, line: 0 });
  return { file, root, files: state.files, comments: state.comments, includes: state.includes };
}
