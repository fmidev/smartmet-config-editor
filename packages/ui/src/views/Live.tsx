import { useEffect, useState } from "react";
import type { FindingDto } from "@smartmet-config-editor/server/dto";
import { api } from "../api";
import type { Target } from "../App";

export function Live({ cluster, go }: { cluster: string; go: (t: Target) => void }) {
  const [findings, setFindings] = useState<FindingDto[] | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    void api.lastLive(cluster).then(setFindings);
  }, [cluster]);
  const run = async () => {
    setRunning(true);
    setError(undefined);
    try {
      setFindings(await api.live(cluster));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };
  return (
    <section>
      <div className="toolbar">
        <button onClick={run} disabled={running}>
          {running ? "Asking the servers…" : `Check the running servers of ${cluster}`}
        </button>
        <span className="muted">
          Asks each backend host (public admin requests, one host at a time) which querydata and grid producers it has loaded, and
          compares them with the configuration.
        </span>
      </div>
      {error && <div className="bad">{error}</div>}
      {findings && findings.length === 0 && <p>Every configured producer has data on every host.</p>}
      {findings && findings.length > 0 && (
        <table className="findings">
          <tbody>
            {findings.map((f, i) => (
              <tr key={i}>
                <td>
                  <span className={`lv ${f.level}`}>{f.level}</span>
                </td>
                <td className="where">
                  {f.path ? (
                    <a onClick={() => go({ view: "files", cluster, path: f.path, line: f.line })}>
                      {f.path}:{f.line}
                    </a>
                  ) : (
                    f.hosts?.join(", ")
                  )}
                </td>
                <td>
                  <span className="rule">{f.rule}</span> {f.message}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
