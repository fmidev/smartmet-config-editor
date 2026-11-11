import { useEffect, useState } from "react";
import type { GridProducersDto, StateDto } from "@smartmet-config-editor/server/dto";
import { api } from "../api";

/** The grid engine's producer list next to the loaders' list, with actions that edit both. */
export function GridProducers({ state, cluster, onChanged, notify }: { state: StateDto; cluster: string; onChanged: () => Promise<void>; notify: (s: string) => void }) {
  const [data, setData] = useState<GridProducersDto>();
  const [filter, setFilter] = useState<"all" | "mismatch">("mismatch");
  const [name, setName] = useState("");
  const [geometries, setGeometries] = useState("");
  const [fields, setFields] = useState("1;1;1");
  const [also, setAlso] = useState<string[]>([]);
  useEffect(() => {
    void api.gridProducers(cluster).then(setData);
  }, [cluster]);
  if (!data) return null;
  if (data.engineFiles.length === 0) return <p className="muted">No grid engine producer list in {cluster}.</p>;
  const others = state.clusters.filter((c) => c.name !== cluster).map((c) => c.name);
  const act = async (op: "add" | "remove", n: string, g: string[]) => {
    try {
      const r = await api.gridProducer({ cluster, op, name: n, geometries: g, fields, alsoClusters: also });
      notify(r.ok ? `${op === "add" ? "Added" : "Removed"} ${n.toUpperCase()} in ${r.changed.map((c) => `${c.cluster}/${c.path}`).join(", ")}` : (r.message ?? "Not changed"));
      await onChanged();
    } catch (e) {
      notify((e as Error).message);
    }
  };
  const shown = data.producers.filter((p) => filter === "all" || p.served !== p.loaded);
  return (
    <section>
      <div className="toolbar">
        <span>
          served: <code>{data.engineFiles.join(", ")}</code> loaded: <code>{data.loaderFiles.join(", ") || "no loader list found"}</code>
        </span>
        <select value={filter} onChange={(e) => setFilter(e.target.value as "all" | "mismatch")}>
          <option value="mismatch">only producers in one list ({data.producers.filter((p) => p.served !== p.loaded).length})</option>
          <option value="all">every producer ({data.producers.length})</option>
        </select>
        {others.length > 0 && (
          <span className="also-apply">
            changes also in
            {others.map((c) => (
              <label key={c}>
                <input type="checkbox" checked={also.includes(c)} onChange={(e) => setAlso(e.target.checked ? [...also, c] : also.filter((x) => x !== c))} />
                {c}
              </label>
            ))}
          </span>
        )}
      </div>
      <form
        className="commit"
        onSubmit={(e) => {
          e.preventDefault();
          void act("add", name, geometries.split(/[\s,]+/).filter(Boolean));
        }}
      >
        <label>
          Producer <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Geometries <input value={geometries} onChange={(e) => setGeometries(e.target.value)} placeholder="1138, 1110" />
        </label>
        <label title="Loader fields after the name: flag; first loop; interval in loops">
          Loader fields <input value={fields} onChange={(e) => setFields(e.target.value)} size={8} />
        </label>
        <button type="submit" disabled={!name.trim()}>
          Add to both lists
        </button>
      </form>
      <table className="findings">
        <thead>
          <tr>
            <th>Producer</th>
            <th>Served (geometries)</th>
            <th>Loaded</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {shown.map((p) => (
            <tr key={p.name} className={p.served !== p.loaded ? "row-warning" : ""}>
              <td>{p.name}</td>
              <td>{p.served ? (p.concatOnly ? "only extends other producers" : p.geometries.filter(Boolean).join(", ") || <span className="bad">served without a geometry id</span>) : <span className="bad">not served</span>}</td>
              <td>{p.loaded ? "yes" : <span className="bad">not loaded</span>}</td>
              <td className="ops">
                {!p.loaded && <button onClick={() => act("add", p.name, p.geometries)}>Load it</button>}
                {!p.served && (
                  <button
                    onClick={() => {
                      setName(p.name);
                      setGeometries("");
                    }}
                    title="Fill in the form above with its geometries"
                  >
                    Serve it…
                  </button>
                )}
                <button onClick={() => act("remove", p.name, [])}>Remove from both</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
