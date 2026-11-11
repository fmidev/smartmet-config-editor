/** Severity of a finding. */
export type Level = "error" | "warning" | "notice";

/** A position in a file. `file` is absolute; reports print it relative to the cluster root. */
export interface Loc {
  file: string;
  line: number;
}

/** One problem found in a cluster configuration. */
export interface Finding {
  /** Rule id, for example "parse-error". */
  rule: string;
  level: Level;
  message: string;
  loc?: Loc;
  /** Cluster name. */
  cluster: string;
  /** Hosts the finding applies to; absent when it applies to every host. */
  hosts?: string[];
  /**
   * Identity of the finding independent of the cluster (rule + file relative to the cluster root +
   * rule-specific detail), used to report the same issue in adjacent clusters.
   */
  key: string;
}
