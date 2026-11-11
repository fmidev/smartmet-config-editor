import { useEffect, useState } from "react";
import type { GridMappingsDto, MappingPlanDto } from "@smartmet-config-editor/server/dto";
import { api } from "../api";

type FilePlan = MappingPlanDto["files"][number];

/** One mapping file's new lines: choose, check and insert them. */
function FileMerge({ cluster, plan, onChanged, notify }: { cluster: string; plan: FilePlan; onChanged: () => Promise<void>; notify: (s: string) => void }) {
  const fresh = plan.items.filter((i) => i.status === "new");
  const present = plan.items.filter((i) => i.status === "present");
  const invalid = plan.items.filter((i) => i.status === "invalid");
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(fresh.filter((i) => !i.issues.some((x) => x.level === "error")).map((i) => i.line)));
  const [newDefault, setNewDefault] = useState<Set<string>>(new Set());
  const toggle = (set: Set<string>, value: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(value);
    else next.delete(value);
    return next;
  };
  const insert = async () => {
    const choices = fresh.filter((i) => chosen.has(i.line)).map((i) => ({ line: i.line, newDefault: newDefault.has(i.line) }));
    const r = await api.mergeMappings({ cluster, path: plan.path, hash: plan.hash, choices });
    notify(r.ok ? `Inserted ${choices.length} line(s) into ${plan.path}` : (r.message ?? "Not inserted"));
    await onChanged();
  };
  return (
    <div className="mapping-file">
      <div className="toolbar">
        <strong>{plan.path}</strong>
        <span className="muted">
          {plan.type}: {fresh.length} new, {present.length} already mapped{invalid.length ? `, ${invalid.length} invalid` : ""}
        </span>
        <button onClick={insert} disabled={chosen.size === 0}>
          Insert {chosen.size} chosen line(s)
        </button>
      </div>
      {fresh.length > 0 && (
        <table className="findings mappings">
          <thead>
            <tr>
              <th />
              <th>Line to insert</th>
              <th>Default level (before → in level order)</th>
              <th>Checks</th>
            </tr>
          </thead>
          <tbody>
            {fresh.map((i) => (
              <tr key={i.line} className={i.issues.some((x) => x.level === "error") ? "row-error" : i.issues.some((x) => x.level === "warning") ? "row-warning" : ""}>
                <td>
                  <input type="checkbox" checked={chosen.has(i.line)} onChange={(e) => setChosen(toggle(chosen, i.line, e.target.checked))} />
                </td>
                <td>
                  <code>{i.line}</code>
                  {i.line !== i.auto && (
                    <div className="muted">
                      engine wrote <code>{i.auto}</code>
                    </div>
                  )}
                </td>
                <td>
                  {i.defaultBefore ?? <span className="muted">new group</span>}
                  {i.changesDefault && (
                    <label className="newdefault" title="Insert in level order: this line becomes the default level of the group">
                      <input type="checkbox" checked={newDefault.has(i.line)} onChange={(e) => setNewDefault(toggle(newDefault, i.line, e.target.checked))} />
                      make {i.defaultInRuleOrder} the default
                    </label>
                  )}
                </td>
                <td>
                  {i.issues.map((x, k) => (
                    <div key={k} className={`lv-text ${x.level}`}>
                      {x.message}
                    </div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {present.length > 0 && (
        <details>
          <summary className="muted">{present.length} line(s) already in the mapping files: the server has not read the current configuration yet</summary>
          <pre className="status">{present.map((i) => `${i.auto}    (${i.presentIn})`).join("\n")}</pre>
        </details>
      )}
    </div>
  );
}

/** The grid engine's automatically written mapping lines, merged into the mapping files. */
export function GridMappings({ cluster, onChanged, notify }: { cluster: string; onChanged: () => Promise<void>; notify: (s: string) => void }) {
  const [info, setInfo] = useState<GridMappingsDto>();
  const [host, setHost] = useState("");
  const [text, setText] = useState("");
  const [type, setType] = useState("fmi");
  const [plan, setPlan] = useState<MappingPlanDto>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api.gridMappings(cluster).then((i) => {
      setInfo(i);
      setHost(i.hosts[0] ?? "");
    });
  }, [cluster]);
  if (!info) return null;
  if (info.files.length === 0) return <p className="muted">No grid engine mapping files in {cluster}.</p>;
  const fetchPlan = async (fromHost: boolean) => {
    setBusy(true);
    try {
      setPlan(await api.planMappings(fromHost ? { cluster, host } : { cluster, text, type }));
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <p className="muted">
        The grid engine writes mappings for parameters the mapping files do not have into its automatic mapping files on each
        server. Here they are checked (interpolation methods, grid-files definitions) and inserted into the mapping files where
        they keep the current default levels, unless you choose otherwise.
      </p>
      <div className="toolbar">
        <label>
          Server{" "}
          <select value={host} onChange={(e) => setHost(e.target.value)}>
            {info.hosts.map((h) => (
              <option key={h}>{h}</option>
            ))}
          </select>
        </label>
        <button disabled={!host || busy} onClick={() => fetchPlan(true)}>
          Fetch the automatic mappings
        </button>
        <span className="muted">or paste an automatic mapping file:</span>
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option>fmi</option>
          <option>newbase</option>
          <option>netCdf</option>
        </select>
        <button disabled={!text.trim() || busy} onClick={() => fetchPlan(false)}>
          Check pasted lines
        </button>
      </div>
      <textarea className="paste" value={text} onChange={(e) => setText(e.target.value)} placeholder="Lines of mapping_fmi_auto.csv" rows={3} />
      {plan?.unmatched.map((u) => (
        <p key={u.type} className="bad">
          {u.lines} {u.type} line(s): no mapping_{u.type}.csv among the engine's mapping files ({info.files.join(", ")})
        </p>
      ))}
      {plan?.files.map((f) => (
        <FileMerge
          key={`${f.path}-${f.hash}`}
          cluster={cluster}
          plan={f}
          onChanged={async () => {
            await onChanged();
            setPlan(undefined);
          }}
          notify={notify}
        />
      ))}
    </section>
  );
}
