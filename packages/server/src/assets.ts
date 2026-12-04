// Where the editor's files are: next to the bundle when installed from the RPM
// (/usr/share/smartmet-config-editor/ui), else in the source layout of the workspace.

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

/** `bundled` beside `here` when it exists, else `dev` relative to `here`. */
export function assetDir(here: string, bundled: string, dev: string): string {
  const beside = join(here, bundled);
  return existsSync(beside) ? beside : resolve(here, dev);
}
