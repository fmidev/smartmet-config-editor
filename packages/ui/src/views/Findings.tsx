import { useEffect, useMemo, useState } from "react";
import type { FindingDto, Level, StateDto } from "@smartmet-config-editor/server/dto";
import { api } from "../api";
import type { Target } from "../App";

const LEVELS: Level[] = ["error", "warning", "notice"];

function Accept({ f, onDone }: { f: FindingDto; onDone: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [also, setAlso] = useState<string[]>([]);
  if (!open)
    return (
      <button className="small" title="Record this finding as intended, with a reason" onClick={() => setOpen(true)}>
        Accept
      </button>
    );
  return (
    <form
      className="accept"
      onSubmit={(e) => {
        e.preventDefault();
        void api
          .accept({ cluster: f.cluster, rule: f.rule, path: f.path, contains: f.detail, reason, alsoClusters: also })
          .then((r) => onDone(r.ok ? "Accepted" : (r.message ?? "Not accepted")), (err: Error) => onDone(err.message));
      }}
    >
      <input autoFocus placeholder="Why this is intended" value={reason} onChange={(e) => setReason(e.target.value)} size={40} />
      {f.alsoIn.map((c) => (
        <label key={c}>
          <input type="checkbox" checked={also.includes(c)} onChange={(e) => setAlso(e.target.checked ? [...also, c] : also.filter((x) => x !== c))} />
          {c}
        </label>
      ))}
      <button type="submit" disabled={!reason.trim()}>
        Accept
      </button>
      <button type="button" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </form>
  );
}

export function Findings({
  state,
  cluster,
  go,
  onChanged,
  notify,
}: {
  state: StateDto;
  cluster?: string;
  go: (t: Target) => void;
  onChanged: () => Promise<void>;
  notify: (s: string) => void;
}) {
  const [all, setAll] = useState<FindingDto[]>([]);
  const [levels, setLevels] = useState<Set<Level>>(new Set(["error", "warning"]));
  const [rule, setRule] = useState("");
  const [text, setText] = useState("");
  const [onlyCluster, setOnlyCluster] = useState(true);
  const [showAccepted, setShowAccepted] = useState(false);

  useEffect(() => {
    void api.findings().then(setAll);
  }, []);

  const rules = useMemo(() => [...new Set(all.map((f) => f.rule))].sort(), [all]);
  const shown = all.filter(
    (f) =>
      levels.has(f.level) &&
      (showAccepted || !f.accepted) &&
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
        <label>
          <input type="checkbox" checked={showAccepted} onChange={(e) => setShowAccepted(e.target.checked)} /> accepted ({all.filter((f) => f.accepted && (!onlyCluster || f.cluster === cluster)).length})
        </label>
        <span className="muted">{shown.length} shown</span>
      </div>
      <table className="findings">
        <tbody>
          {shown.map((f, i) => (
            <tr key={i} className={f.accepted ? "accepted" : ""}>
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
                {f.accepted ? (
                  <div className="muted">
                    accepted: {f.accepted.reason}
                    {f.accepted.by ? ` (${f.accepted.by}${f.accepted.date ? `, ${f.accepted.date}` : ""})` : ""}
                  </div>
                ) : (
                  <Accept
                    f={f}
                    onDone={(m) => {
                      notify(m);
                      void onChanged();
                    }}
                  />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
