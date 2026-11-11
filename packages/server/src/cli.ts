#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DEFAULT_SCHEMA_DIR, type ClusterSpec } from "@smartmet-config-editor/core";
import { buildApp, type AuthOptions } from "./app.js";
import { Workspace } from "./workspace.js";

const USAGE = `Usage: smartmet-config-editor [options] <cluster-checkout>...

Edits SmartMet Server cluster configurations, checking them as you go.

Options:
  --schemas <path>      module schemas (repeatable; default ${DEFAULT_SCHEMA_DIR})
  --settings <file>     cluster settings, as for smartmet-config-check
  --port <n>            port (default 8766; 0 picks a free one)
  --host <address>      address to listen on (default 127.0.0.1)
  --user-header <name>  trust this header for the user name, set by an authenticating reverse
                        proxy (for a shared host); without it a token is printed in the URL
  --allow-push          allow pushing the editor's commits (topic branches only)
  --live-url <tmpl>     URL of a host's server for live checks (default http://{host}:{port})
  -h, --help            show this help
`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      schemas: { type: "string", multiple: true },
      settings: { type: "string" },
      port: { type: "string", default: "8766" },
      host: { type: "string", default: "127.0.0.1" },
      "user-header": { type: "string" },
      "allow-push": { type: "boolean" },
      "live-url": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    process.exitCode = values.help ? 0 : 2;
    return;
  }
  const settings = values.settings
    ? (JSON.parse(readFileSync(values.settings, "utf8")) as { clusters?: Record<string, Partial<ClusterSpec>> })
    : {};
  const clusters: ClusterSpec[] = positionals.map((dir) => {
    const name = basename(resolve(dir));
    return { ...(settings.clusters?.[name] ?? {}), name, root: resolve(dir) };
  });
  const workspace = new Workspace({
    clusters,
    schemaPaths: values.schemas ?? [DEFAULT_SCHEMA_DIR],
    allowPush: values["allow-push"],
  });
  workspace.liveUrl = values["live-url"];
  const userHeader = values["user-header"];
  const token = userHeader ? undefined : randomBytes(18).toString("base64url");
  const port = Number(values.port);
  const here = dirname(fileURLToPath(import.meta.url));
  const uiDir = resolve(here, "../../ui/dist");
  const auth: AuthOptions = { token, userHeader };
  const app = await buildApp({ workspace, auth, uiDir });
  const address = await app.listen({ port, host: values.host });
  const actual = new URL(address).port;
  if (token) {
    // Accept only the local Host names (DNS rebinding protection).
    auth.hosts = [`127.0.0.1:${actual}`, `localhost:${actual}`, `[::1]:${actual}`];
    process.stdout.write(`Open http://127.0.0.1:${actual}/#token=${token}\n`);
  } else {
    process.stdout.write(`Listening on ${address}; users are identified by ${userHeader}\n`);
    if (!/^(127\.|localhost$|::1$|\[::1\]$)/.test(values.host ?? ""))
      process.stderr.write(
        `Warning: listening on ${values.host} trusts ${userHeader} from anyone who can reach the port. ` +
          "Listen on 127.0.0.1 behind the authenticating proxy, or firewall the port to the proxy only.\n",
      );
  }
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
});
