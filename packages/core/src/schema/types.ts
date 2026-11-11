/**
 * Module configuration schemas (format "smartmet-config-schema/1"). Each SmartMet module ships one
 * in its repository (`cnf/config-schema.json`), installed as
 * `/usr/share/smartmet/config-schema/<module>.json`. See docs/schema-format.md.
 */

/** libconfig scalar types; libconfig++ never converts between them. */
export type ScalarTypeName = "int" | "int64" | "float" | "bool" | "string";

/** Value formats checked inside strings (and some ints). */
export type StringFormat =
  | "duration" // Fmi::TimeParser::parse_duration: ISO 8601 (PT1H) or [+-]N[smhdwy], minutes by default
  | "regex" // boost::regex
  | "threads" // spine parse_threads: a count or "N%" of the hardware threads
  | "size" // spine parseSize: bytes, optionally with a unit such as "32G"
  | "path"; // a file or directory name

export type Level = "error" | "warning" | "notice";

interface Common {
  doc?: string;
  /** A missing mandatory setting stops the module. */
  mandatory?: boolean;
  /** The value used when the setting is absent, as the code has it. */
  default?: unknown;
  /** Words for a default that is not a constant ("start_limit", "all CPUs"). */
  defaultDoc?: string;
  /** The setting may be given per host in `overrides` (spine lookupHostSetting). */
  hostOverride?: boolean;
  /** Still read, but should not be used; the message says what to use instead. */
  deprecated?: string;
  /** No longer read: setting it has no effect. The message says what replaced it. */
  removed?: string;
  /** Level of a set `removed` setting: "error" when the module refuses to start with it. Default warning. */
  removedLevel?: Level;
  /** Package version that added the setting. */
  since?: string;
  /** A credential: its value is never shown. */
  secret?: boolean;
  /** The value names something defined in another module of the same server (see RefersTo). */
  refersTo?: RefersTo;
}

/**
 * A reference to names defined by another module: the strings of the array (or the member
 * names of the group) at `names` in that module's configuration, plus the `aliases` member of
 * each named group if given. Example: {"module": "engines.querydata", "names": "producers",
 * "aliases": "alias"}.
 */
export interface RefersTo {
  module: string;
  names: string;
  aliases?: string;
  /** Comparison ignores case. */
  ignoreCase?: boolean;
  /** Values that are always accepted (keywords such as "default"). */
  allow?: string[];
}

export interface ScalarNode extends Common {
  type: ScalarTypeName;
  min?: number;
  max?: number;
  /** Level of a min/max violation: "error" when the module refuses the value. Default warning. */
  rangeLevel?: Level;
  enum?: Array<string | number | boolean>;
  /** Case-insensitive enum comparison. */
  enumIgnoreCase?: boolean;
  format?: StringFormat;
  /** Smallest accepted duration in seconds, for format "duration". */
  minSeconds?: number;
  /** For format "path": what the path is relative to. */
  pathBase?: "file-dir" | "include-dir" | "absolute" | "host";
  unit?: string;
}

export interface GroupNode extends Common {
  type: "group";
  settings?: Record<string, Node>;
  /**
   * Members whose names are listed by another setting (querydata: the groups named in
   * `producers`). `namesFrom` is a path from the group.
   */
  named?: { namesFrom: string; node: Node; orphanLevel?: Level };
  /** Members with any name (a map); the key must match `keyPattern` if given. */
  map?: { node: Node; keyPattern?: string };
  /** Level for members the schema does not know. Default "warning"; "error" if the module rejects them; "allow". */
  additional?: Level | "allow";
}

export interface ListNode extends Common {
  type: "list" | "array";
  items: Node;
  minItems?: number;
  maxItems?: number;
}

/** A setting that accepts several shapes (a string or an array of strings, for example). */
export interface OneOfNode extends Common {
  type: "oneOf";
  options: Node[];
}

/** spine `overrides`: a list of groups with `name = [...]` and host-specific values. */
export interface OverridesNode extends Common {
  type: "overrides";
}

export interface RefNode extends Common {
  $ref: string;
}

export type Node = ScalarNode | GroupNode | ListNode | OneOfNode | OverridesNode | RefNode;

export interface Schema {
  schema: "smartmet-config-schema/1";
  /** Module id as in backend.conf: "engines.querydata", "plugins.wms"; "server" for the main file. */
  module: string;
  /** RPM package that ships the module. */
  package?: string;
  /** The file format: libconfig, or the grid-files configuration format. */
  format: "libconfig" | "gridconf";
  doc?: string;
  /** Schemas whose root settings are merged into this one (the server extends spine's main settings). */
  extends?: string[];
  defs?: Record<string, Node>;
  root: GroupNode;
  /** Where the schema was loaded from. */
  source?: string;
}

export function isRef(node: Node): node is RefNode {
  return "$ref" in node;
}
