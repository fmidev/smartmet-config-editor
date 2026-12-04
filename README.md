# SmartMet Server configuration editor

Checks (and, later, edits) SmartMet Server cluster configurations: the `backend.conf` /
`frontend.conf` of a cluster with every engine, plugin and tool configuration they lead to.

This repository holds `smack` (SMArtmet Configuration checK): `smack` checks and `smack edit`
starts the editor. It reads the configuration the way
the servers do, reports errors, suspect settings and inconsistencies, and never shows a secret.
See [docs/ci.md](docs/ci.md) for checking configuration repositories in CI.
Settings are checked against module schemas (types, ranges, defaults, removed settings) that
live in the module repositories, see [docs/schema-format.md](docs/schema-format.md).

## Install and run

Node.js 22.

```sh
npm ci && npm run build
node packages/cli/dist/main.js <cluster-checkout>...   # smack, after npm link
```

or as an RPM (noarch; it needs the system Node.js 22, on EL8/EL9 `dnf module enable nodejs:22`):

```sh
make rpm    # ~/redhat/RPMS/noarch/smartmet-config-editor-*.noarch.rpm
```

The RPM installs `/usr/bin/smack` and, in `/usr/share/smartmet-config-editor`, the checker and the
editor server bundled into one file with the UI beside it; no `node_modules`. `make rpm` puts an
npm cache in the source tarball, so the build itself needs no network.
`make test` runs the typecheck and the unit tests, and with the RPM installed also
`packaging/test-installed.sh` (smack checks a minimal cluster; smack edit serves the UI and the
API). CircleCI builds, installs and tests the RPM on RHEL 8, 9 and 10.

Give all clusters that belong together in one run: absolute paths from one cluster into another
are reported, and every finding says which other clusters have the same issue.

Options:

- `--format text|json`: compiler-style text (default) or JSON for CI and tools.
- `--fail-on error|warning|notice`: the exit status is 1 if a finding of this level or worse exists (default `error`).
- `--min-level error|warning|notice`: leave out lower levels from the output.
- `--settings <file>`: per-cluster settings, see below.
- `--schemas <path>`: module schemas: a schema file, a directory of schemas, or a directory of
  module checkouts (`<repo>/cnf/config-schema.json`, for example `~/hub`). Repeatable. Default
  `/usr/share/smartmet/config-schema`. `--no-schemas` skips the schema checks.
- `scripts/collect-schemas.sh <dir of checkouts> <out dir> [branch]` copies the schemas of a
  branch (default `config-schema`) of every module checkout into one directory, named as the
  RPMs install them, without touching the working trees; use the directory with `--schemas`.
- `--module <id> <file>...`: check single configuration files of one module against its schema,
  for the module's own tests.

The cluster name is the checkout directory's name.

### Settings

```json
{
  "clusters": {
    "example": {
      "installRoot": "/etc/smartmet/example",
      "hosts": { "backend": ["b1.example.org", "b2.example.org"], "frontend": ["f1.example.org"] },
      "env": { "HOME": "/home/smartmet", "SMARTMET_ENV_FILE": "/etc/smartmet/env.cfg" },
      "entryPoints": ["tools/loader.cfg"],
      "formats": { "plugins.example": "unchecked" }
    }
  }
}
```

- `installRoot`: where the checkout is installed on the servers, so absolute paths map back into
  the checkout. Without it, a path containing `/<cluster name>/` is mapped if the rest exists in
  that cluster's checkout.
- `hosts`: per role (the main file's name without `.conf`). By default hosts are derived from the
  files matching `configfile` settings that use `$(HOSTNAME)`.
- `env`: the environment the servers and tools run with, for `$(VAR)`, `@ifdef` and `@include`.
- `entryPoints`: files read by programs other than `smartmetd`. Grid-format files with
  `smartmet.tools.*` settings are found automatically.
- `formats`: `libconfig`, `gridconf` (grid-files configuration format) or `unchecked`, per
  module. Defaults: the grid engine, grid-gui and grid-admin use `gridconf`; q3 is `unchecked`.

## The editor

```sh
npm ci && npm run build
node packages/cli/dist/main.js edit --schemas ~/hub <cluster-checkout>...   # smack edit
```

It prints a URL with a one-time token (`http://127.0.0.1:8766/#token=...`); open it. On a shared
internal host, run it behind an authenticating reverse proxy with `--user-header X-Remote-User`
(the proxy sets the user name) and `--host` as needed; every user should work in their own
checkouts. Options: `--port`, `--settings` and `--schemas` as for the checker, `--allow-push`,
`--live-url`.

Views:

- **Findings**: everything the checker reports, filtered by level, rule and text, with the other
  clusters that have the same issue. A finding can be accepted with a reason: it is recorded in
  the cluster's `.smartmet-config-check.json` (also in the other clusters if chosen) and no
  longer fails the check.
- **Settings**: every setting of a module file as its schema describes it: value or default,
  type, documentation, host specific values and findings. Values are edited in place with the
  right libconfig type; a secret can be replaced but is never shown; "Use default" removes a
  setting; a setting read per host can be set for chosen hosts only (an `overrides` entry); an
  edit can be applied to the same file in other clusters at once.
- **Files**: the files with their findings by line; secret values are shown as `<secret>`.
- **Grid producers**: the grid engine's producer list next to the loaders' list; add a producer
  to both, load a served one, or remove one from both.
- **Grid mappings**: the grid engine writes mappings for new parameters into automatic mapping
  files (mappingUpdateFile) on each server's local disk. This view fetches them from a backend
  host (`/admin?what=gridmappingupdates`, grid engine 26.11.11-2 or later) or takes pasted
  lines, checks the interpolation methods (grid-files parameter definitions, the methods the
  file's other mappings of the same parameter use, nearest interpolation for directions) and
  inserts the chosen lines into the mapping files where they belong: existing lines never
  move, and a new line goes after its group's current default unless you choose to make it
  the new default. Lines already in a mapping file are listed separately.
- **Drift**: settings that differ between clusters in files with the same name.
- **Live**: what each backend host's running server has loaded, compared with the configuration.
- **Git**: changed files, the diff (secrets masked), and commits of the editor's changes on a
  topic branch. Commits to main or master are refused; pushing is off unless `--allow-push`.

Every edit changes only the bytes it must, is verified by parsing the result before it is
written, fails if the file changed since it was read, and can be undone and redone. Only
libconfig files are edited (grid-format files are shown read only, apart from the producer
lists).

## What it checks

| Rule | Level | Finds |
| --- | --- | --- |
| `parse-error` | error | syntax errors, missing includes (libconfig and grid-files formats) |
| `missing-configfile` | error | an enabled engine or plugin whose configuration file does not exist |
| `unknown-variable` | warning | `$(VAR)` that is neither a setting nor in the configured environment |
| `grid-producer-not-loaded` | warning | a grid producer the engine serves, or uses to extend another producer's time series, that no loader loads |
| `grid-producer-not-served` | warning | a grid producer a loader loads that the engine does not serve |
| `cross-cluster-path` | warning | a path or `@include` into another cluster's configuration |
| `missing-file` | warning | a referenced configuration file that is not in the checkout |
| `personal-path` | warning | `/home/<user>/` paths |
| `comment-contradicts-value` | warning | a trailing comment stating a different bound than the value |
| `module-disabled` | notice | an engine or plugin disabled on every host but still configured |
| `override-no-host` | notice | an `overrides` entry matching none of the cluster's hosts |
| `unreferenced-file` | notice | a file nothing refers to |
| `committed-secret` | notice | credentials committed to the repository (counted, never shown) |
| `grid-mapping-default` | warning | a mapping group whose default (first E line) is a worse level than another E line (rules of gridmappings.py) |
| `grid-mapping-direction` | warning | a direction parameter mapped without nearest (2) area interpolation |
| `grid-mapping-duplicate` | warning | the same mapping twice in a file (the first one wins) |

With schemas, also `setting-type`, `setting-value`, `setting-range`, `missing-setting`,
`unknown-setting`, `removed-setting`, `deprecated-setting`, `override-ignored` and
`default-used`; see [docs/schema-format.md](docs/schema-format.md).

Host-specific `overrides` are applied per host as spine does (first matching entry that has the
setting; names match host name prefixes).

## Secrets

Values of settings whose names look like credentials (`password`, `user`, `apikey`,
`connection-string`, ...) and strings that embed credentials (`scheme://user:pw@`,
`password=...`) are replaced while parsing. No tree, finding, report or log contains them.

## Tests

```sh
npm test
```

Unit tests use synthetic configurations only. Real cluster configurations never go into this
repository; to test against them:

```sh
make -C reference    # config-dump, the reference parser built on the libconfig C library
scripts/collect-schemas.sh <dir of module checkouts> <schema dir>
CONFIG_CORPUS=<dir with cluster checkouts> CONFIG_CORPUS_EXPECT=<expected.json> \
  CONFIG_SCHEMAS=<schema dir> npm run test:corpus
```

Collect the schemas from the branch rather than pointing `CONFIG_SCHEMAS` at the checkouts: a
module checked out on a branch without its schema would otherwise make expected findings go
missing.

The corpus tests compare this parser with libconfig on every `.conf` and `.cfg` file, check that
every known issue listed in the expectations file is reported, and check that no secret value
from the corpus appears in the output. Their failure messages never contain configuration values.
