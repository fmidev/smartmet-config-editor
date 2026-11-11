/** Types exchanged between the editor server and the UI. */

export type Level = "error" | "warning" | "notice";

export interface FindingDto {
  rule: string;
  level: Level;
  message: string;
  cluster: string;
  path?: string;
  line?: number;
  hosts?: string[];
  alsoIn: string[];
  /** What the finding is about (a setting path, a producer, a value), for accepting it. */
  detail?: string;
  /** Accepted in the cluster's .smartmet-config-check.json. */
  accepted?: { reason: string; by?: string; date?: string };
}

export interface ClusterDto {
  name: string;
  roles: Array<{ name: string; main: string; hosts: string[] }>;
  modules: Array<{ id: string; file: string; format: string; via: string }>;
  branch: string;
  changed: string[];
  counts: Record<Level, number>;
}

export interface StateDto {
  clusters: ClusterDto[];
  schemas: string[];
  user: string;
  canUndo: boolean;
  canRedo: boolean;
  allowPush: boolean;
}

export interface FileDto {
  cluster: string;
  path: string;
  /** The text with every secret value replaced by <secret>. */
  text: string;
  /** Hash of the real file content, for conflict detection. */
  hash: string;
  format: string;
  module?: string;
  findings: FindingDto[];
}

/** One setting of a module, as the schema describes it and the file has it. */
export interface SettingRowDto {
  path: string;
  depth: number;
  kind: "scalar" | "group" | "list" | "array" | "oneOf" | "overrides";
  type?: string;
  doc?: string;
  default?: string;
  mandatory?: boolean;
  hostOverride?: boolean;
  removed?: string;
  deprecated?: string;
  secret?: boolean;
  enum?: Array<string | number | boolean>;
  unit?: string;
  min?: number;
  max?: number;
  /** The value as written (secrets as <secret>), absent if not set. */
  value?: string;
  /** Per host values where overrides change it (main files). */
  hostValues?: Record<string, string>;
  /** Where the value is: path relative to the cluster root and line. */
  source?: { path: string; line: number };
  /** True if the setting is in the file but not in the schema. */
  unknown?: boolean;
  findings: FindingDto[];
}

export interface ModuleDto {
  cluster: string;
  module: string;
  file: string;
  format: string;
  schema?: { source: string; doc?: string };
  /** For a server main file: its hosts, for host-specific values. */
  hosts?: string[];
  rows: SettingRowDto[];
}

export interface AcceptRequest {
  cluster: string;
  rule: string;
  path?: string;
  contains?: string;
  reason: string;
  /** Accept the same finding in these clusters too. */
  alsoClusters?: string[];
}

export interface GridProducersDto {
  cluster: string;
  engineFiles: string[];
  loaderFiles: string[];
  producers: Array<{ name: string; geometries: string[]; served: boolean; concatOnly: boolean; loaded: boolean }>;
}

export interface GridProducerRequest {
  cluster: string;
  op: "add" | "remove";
  name: string;
  geometries?: string[];
  /** Loader fields after the name, default "1;1;1" (flag; first loop; interval). */
  fields?: string;
  alsoClusters?: string[];
}

export interface GridMappingsDto {
  cluster: string;
  /** The engine's mapping files, relative paths, in reading order. */
  files: string[];
  /** Backend hosts with the grid engine, to ask for their automatic mapping lines. */
  hosts: string[];
}

export interface MappingPlanRequest {
  cluster: string;
  /** Ask this host's server (what=gridmappingupdates), or use the pasted lines. */
  host?: string;
  text?: string;
  /** For pasted lines: fmi, newbase or netCdf. */
  type?: string;
}

export interface MappingPlanDto {
  /** Per target file. */
  files: Array<{
    type: string;
    path: string;
    hash: string;
    items: Array<{
      auto: string;
      line: string;
      status: "new" | "present" | "invalid";
      presentIn?: string;
      group: string;
      defaultBefore?: string;
      defaultInRuleOrder?: string;
      changesDefault: boolean;
      issues: Array<{ level: "error" | "warning" | "notice"; message: string }>;
    }>;
  }>;
  /** Auto lines of a type with no mapping file. */
  unmatched: Array<{ type: string; lines: number }>;
}

export interface MappingMergeRequest {
  cluster: string;
  path: string;
  hash: string;
  choices: Array<{ line: string; newDefault?: boolean }>;
}

export interface DriftDto {
  /** Relative file path present in several clusters. */
  path: string;
  setting: string;
  values: Record<string, string | null>;
}

export interface GitDto {
  cluster: string;
  branch: string;
  status: string[];
  log: string[];
  /** git diff with secret values masked. */
  diff: string;
}

/** A value to write, as the core's Literal. */
export type LiteralDto =
  | { type: "int" | "int64" | "float"; value: number }
  | { type: "bool"; value: boolean }
  | { type: "string"; value: string }
  | { type: "array"; items: LiteralDto[] };

export interface EditRequest {
  cluster: string;
  /** File relative to the cluster root. */
  path: string;
  /** Hash of the file as the client saw it. */
  hash: string;
  op: "set" | "remove";
  setting: string;
  literal?: LiteralDto;
  /** Set the value only for these hosts, in the main file's overrides. */
  hosts?: string[];
  /** Apply the same edit to the same file in these other clusters too. */
  alsoClusters?: string[];
}

export interface EditResult {
  ok: boolean;
  /** For a conflict: the file changed since the client read it. */
  conflict?: boolean;
  message?: string;
  changed: Array<{ cluster: string; path: string; hash: string }>;
}
