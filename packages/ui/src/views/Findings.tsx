import { useEffect, useMemo, useState } from "react";
import type { FindingDto, Level, StateDto } from "@smartmet-config-editor/server/dto";
import { api } from "../api";
import type { Target } from "../App";

const LEVELS: Level[] = ["error", "warning", "notice"];

export function Findings({ state, cluster, go }: { state: StateDto; cluster?: string; go: (t: Target) => void }) {
  const [all, setAll] = useState<FindingDto[]>([]);
  const [levels, setLevels] = useState<Set<Level>>(new Set(["error", "warning"]));
  const [rule, setRule] = useState("");
  const [text, setText] = useState("");
  const [onlyCluster, setOnlyCluster] = useState(true);

  useEffect(() => {
    void api.findings().then(setAll);
  }, []);

  const rules = useMemo(() => [...new Set(all.map((f) => f.rule))].sort(), [all]);
  const shown = all.filter(
    (f) =>
      levels.has(f.level) &&
      (!rule || f.rule === rule) &&
      (!onlyCluster || f.cluster === cluster) &&
      (!text || `${f.path} ${f.message}`.toLowerCase().includes(text.toLowerCase())),
  );
  const isModuleFile = (f: FindingDto) => state.clusters.find((c) => c.name === f.cluster)?.modules.some((m) => m.file === f.path);

  return (
    <section>
      <div className="toolbar">
        {LEVELS.map((l) => (
          <label key={l} className={`lv ${l}`}>
            <input
              type="checkbox"
              checked={levels.has(l)}
              onChange={(e) => {
                const next = new Set(levels);
                if (e.target.checked) next.add(l);
                else next.delete(l);
                setLevels(next);
              }}
            />
            {l} ({all.filter((f) => f.level === l && (!onlyCluster || f.cluster === cluster)).length})
          </label>
        ))}
        <select value={rule} onChange={(e) => setRule(e.target.value)}>
          <option value="">every rule</option>
          {rules.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <input placeholder="Filter" value={text} onChange={(e) => setText(e.target.value)} />
        <label>
          <input type="checkbox" checked={onlyCluster} onChange={(e) => setOnlyCluster(e.target.checked)} /> only {cluster}
        </label>
        <span className="muted">{shown.length} shown</span>
      </div>
      <table className="findings">
        <tbody>
          {shown.map((f, i) => (
            <tr key={i}>
              <td>
                <span className={`lv ${f.level}`}>{f.level}</span>
              </td>
              <td className="where">
                {f.path ? (
                  <a onClick={() => go({ view: "files", cluster: f.cluster, path: f.path, line: f.line })}>
                    {onlyCluster ? "" : `${f.cluster}/`}
                    {f.path}:{f.line}
                  </a>
                ) : (
                  f.cluster
                )}
                {f.path && isModuleFile(f) && (
                  <a className="small" onClick={() => go({ view: "settings", cluster: f.cluster, path: f.path })}>
                    settings
                  </a>
                )}
              </td>
              <td>
                <span className="rule">{f.rule}</span> {f.message}
                {f.hosts && f.hosts.length > 0 && <span className="muted"> hosts: {f.hosts.join(", ")}</span>}
                {f.alsoIn.length > 0 && <span className="also">also in {f.alsoIn.join(", ")}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
