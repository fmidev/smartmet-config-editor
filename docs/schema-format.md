# Configuration schema format

Each SmartMet module describes the configuration settings it reads in `cnf/config-schema.json`
in its own repository. The file is installed with the module's RPM as
`/usr/share/smartmet/config-schema/<module>.json`, so the schema always matches the code that
is installed. `smartmet-config-check` loads them from there by default, or with `--schemas`
from other directories (a directory of module checkouts such as `~/hub` works too).

The schema says what the code does, not what would be nice: write it from the code that reads
the settings, and update it in the same commit as that code.

## File

```json
{
  "schema": "smartmet-config-schema/1",
  "module": "engines.querydata",
  "package": "smartmet-engine-querydata",
  "format": "libconfig",
  "doc": "One or two sentences.",
  "extends": ["spine"],
  "defs": { "producer": { "type": "group", "settings": { } } },
  "root": { "type": "group", "settings": { } }
}
```

- `module`: the module's name as the server's main file names it: `engines.<name>` or
  `plugins.<name>`. The main file itself is `server` (smartmet-server), which extends `spine`
  (the settings spine reads from the main file).
- `format`: `libconfig`, or `gridconf` for modules configured in the grid-files format (grid
  engine, grid-gui, grid-admin, the grid-files library). In `gridconf` files every value is
  text: names are compared case-insensitively, `int`, `float` and `bool` settings must be
  unquoted (the getters throw on quoted values; `bool` accepts true/false/yes/no), any value
  is accepted for a `string`, and top-level `VARIABLE = ...` definitions are not settings.
- `extends`: schemas whose root settings and `defs` are merged into this one.
- `defs`: named nodes for `$ref`.
- `root`: a group node: the top level of the file.

## Nodes

Every node has a `type`, or is a reference `{"$ref": "name"}` to a node in `defs` (other
attributes beside `$ref` override the referenced node's).

### Scalars

`int`, `int64`, `float`, `bool` and `string` are libconfig's types. libconfig++ never converts
between them: an `int` setting read as `long long` or `double`, or an `int64` read as `int`,
throws, and the module does not start. So write the type the C++ code reads:

| C++ | schema type | written as |
| --- | --- | --- |
| `int`, `unsigned int` | `int` | `5` |
| `long long` | `int64` | `5L`, or any value over 2^31 |
| `double` | `float` | `5.0` |
| `bool` | `bool` | `true` |
| `std::string`, `const char*` | `string` | `"x"` |

Attributes:

- `min`, `max`, `unit`: range; `rangeLevel` is `error` when the module refuses values outside
  it, otherwise a violation is a warning.
- `enum`: allowed values; `enumIgnoreCase` for case-insensitive comparison.
- `format` (strings): `duration` (macgyver `parse_duration`: `PT1H` or `[+-]N[smhdwy]`, minutes
  by default; `minSeconds` gives a lower bound), `regex`, `threads` (a count or `N%`), `size`
  (bytes with an optional unit), `path` (with `pathBase`: `file-dir`, `include-dir`,
  `absolute` or `host`).

### Groups

```json
{
  "type": "group",
  "settings": { "name": { "type": "int" } },
  "named": { "namesFrom": "producers", "node": { "$ref": "producer" } },
  "map": { "node": { "type": "string" }, "keyPattern": "^[a-z]+$" },
  "additional": "warning"
}
```

- `settings`: the fixed member names.
- `named`: members whose names another setting lists (querydata's producer groups are named by
  the `producers` array). Listed names without a group are errors; groups that look like such
  members but are not listed are reported with `orphanLevel` (warning by default).
- `map`: members with any name (plugins and engines by name, translations by parameter).
- `additional`: how other members are reported: `warning` (default), `error` when the module
  refuses unknown settings, or `allow`.

### Lists and arrays

`{"type": "list", "items": node}` for `( ... )`, `{"type": "array", "items": scalar}` for
`[ ... ]`, with optional `minItems` and `maxItems`.

### Alternatives

`{"type": "oneOf", "options": [node, ...]}` for settings the code accepts in several shapes,
such as a string or an array of strings.

### Host overrides

`{"type": "overrides"}` is spine's `overrides` list: entries with `name = [host prefixes]` and
host specific values. Only settings marked `hostOverride` (read with `lookupHostSetting` or
similar) are read from there; overriding any other setting has no effect and is reported.

## Attributes of any node

| Attribute | Meaning |
| --- | --- |
| `doc` | What the setting does, in a sentence. |
| `mandatory` | The module does not start without it. |
| `default` | The value the code uses when the setting is absent. |
| `defaultDoc` | Words for a default that is not a constant: `"start_limit"`, `"all CPUs"`. |
| `hostOverride` | The setting may be given per host in `overrides`. |
| `deprecated` | Still read, but should be replaced; the text says by what. |
| `removed` | No longer read: setting it has no effect. The text says what replaced it and since when. |
| `removedLevel` | `error` when the module refuses to start if the removed setting is given (default: warning). |
| `since` | Package version that added the setting. |
| `secret` | A credential. |
| `refersTo` | The value names something another module defines: `{"module": "engines.querydata", "names": "producers", "aliases": "alias", "ignoreCase": false, "allow": ["default"]}` takes the strings of that module's `producers` array (or the member names of a group) and each named group's `alias` values; other values are reported as `unknown-reference`. Not checked when the cluster does not configure that module. |

## What the checker reports

| Rule | Level | When |
| --- | --- | --- |
| `setting-type` | error | the value has another libconfig type than the code reads |
| `setting-value` | error | not in `enum`, or not in the `format` |
| `setting-range` | warning or error | outside `min`/`max`, `minItems`/`maxItems`, `minSeconds` |
| `missing-setting` | error | a `mandatory` setting, or a group listed by a `named` list, is missing |
| `unknown-setting` | warning (or `additional`) | a setting the module does not read; similar names are suggested |
| `removed-setting` | warning | a `removed` setting is set |
| `deprecated-setting` | notice | a `deprecated` setting is set |
| `override-ignored` | warning | an `overrides` entry sets a setting that is not read per host |
| `unknown-reference` | warning | a `refersTo` value the other module does not define |
| `default-used` | notice | a setting with a default is not set (one notice per absent group; none inside repeated elements such as producers) |

## Checking a module's own configurations

```sh
smartmet-config-check --module engines.querydata --schemas <repo dir> test/cnf/querydata.conf
```
