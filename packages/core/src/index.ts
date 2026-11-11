import { loadCluster, PathMapper, type ClusterSpec } from "./cluster.js";
import { check } from "./rules.js";
export { check } from "./rules.js";
export { gridToDocument } from "./gridconf/tree.js";
export { applyEdit, EditError, formatLiteral, planRemove, planSet } from "./libconfig/edit.js";
export type { Literal, TextEdit } from "./libconfig/edit.js";
import type { SchemaRegistry } from "./schema/load.js";
import type { Finding } from "./types.js";

export * from "./types.js";
export * from "./secrets.js";
export * from "./libconfig/tree.js";
export { parseLibconfig, ParseError } from "./libconfig/parse.js";
export { expandVariables, hostLookup } from "./libconfig/spine.js";
export { parseGridConfig, GridConfig } from "./gridconf/parse.js";
export { parseEngineProducers, parseLoaderProducers } from "./gridconf/producers.js";
export { loadCluster, PathMapper, listFiles } from "./cluster.js";
export type { ClusterSpec, Cluster, Role, HostModule, ParsedFile, FileFormat } from "./cluster.js";
export { prepare, formatText, formatJson } from "./report.js";
export { loadSchemas, SchemaRegistry, DEFAULT_SCHEMA_DIR } from "./schema/load.js";
export { validate, durationSeconds } from "./schema/validate.js";
export type { Schema, Node, GroupNode, ScalarNode, ListNode, OneOfNode, OverridesNode, RefNode, ScalarTypeName, StringFormat } from "./schema/types.js";
export type { ReportedFinding } from "./report.js";

/** Checks several clusters together, so paths between them and shared issues are recognised. */
export function checkClusters(specs: ClusterSpec[], options: { schemas?: SchemaRegistry } = {}): Finding[] {
  const mapper = new PathMapper(specs);
  return specs.flatMap((spec) => check(loadCluster(spec, mapper), mapper, options.schemas));
}
