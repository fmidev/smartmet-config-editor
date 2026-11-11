import { isSecretName, parseLibconfig, Secret, walkScalars } from "@smartmet-config-editor/core";

/**
 * Text of configuration files for the browser, with every secret value replaced by <secret>.
 * libconfig files are masked exactly from the parse tree; every file is also masked line by line
 * (name = value with a secret-looking name, credentials in URLs and connection strings), which
 * also covers grid-format, CSV and shell files and lines the parser did not reach.
 */

const LINE = /^(\s*[@A-Za-z_][\w.-]*\s*[=:]\s*)(.*?)(\s*(;|,)?\s*((#|\/\/).*)?)$/;
const URL_CREDENTIALS = /([a-z][a-z0-9+.-]*:\/\/)[^\s:@/"]+:[^\s@/"]+@/gi;
// key=value inside strings and shell lines: PGPASSWORD=x, password=x, user=x
const KEY_VALUE = /([A-Za-z_]*(?:password|passwd|pwd|secret|token|apikey|api_key)|\buser(?:name)?)(\s*=\s*)("[^"]*"|'[^']*'|[^\s;"']+)/gi;
// "name": "value" (JSON) with a secret-looking name
const JSON_PAIR = /("([^"\\]|\\.)*")(\s*:\s*)"([^"\\]|\\.)*"/g;

export function maskLines(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      let out = line
        .replace(URL_CREDENTIALS, "$1<secret>@")
        .replace(KEY_VALUE, (_all: string, name: string, sep: string, value: string) => `${name}${sep}${value.startsWith('"') ? '"<secret>"' : "<secret>"}`)
        .replace(JSON_PAIR, (all: string, key: string, _k: string, sep: string) => (isSecretName(key.slice(1, -1)) ? `${key}${sep}"<secret>"` : all));
      const m = LINE.exec(out);
      if (m) {
        const name = m[1].trim().replace(/\s*[=:]$/, "").split(".").at(-1);
        if (isSecretName(name) && m[2].trim() !== "") out = `${m[1]}${m[2].trim().startsWith('"') ? '"<secret>"' : "<secret>"}${m[3]}`;
      }
      return out;
    })
    .join("\n");
}

/** Masks a file's text: exact ranges for libconfig, then line rules for everything. */
export function maskFile(file: string, text: string, format: string): string {
  let out = text;
  if (format === "libconfig") {
    try {
      const doc = parseLibconfig(file, { read: (f) => (f === file ? text : "") });
      const ranges: Array<[number, number]> = [];
      walkScalars(doc.root, (s) => {
        if (s.value instanceof Secret && s.range && s.loc.file === file) ranges.push([s.range.start, s.range.end]);
      });
      ranges.sort((a, b) => b[0] - a[0]);
      for (const [start, end] of ranges) out = `${out.slice(0, start)}"<secret>"${out.slice(end)}`;
    } catch {
      // unparsable: the line rules below still apply
    }
  }
  return maskLines(out);
}
