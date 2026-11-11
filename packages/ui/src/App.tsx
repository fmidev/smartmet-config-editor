import { useCallback, useEffect, useState } from "react";
import type { StateDto } from "@smartmet-config-editor/server/dto";
import { api, initialParams } from "./api";
import { Drift } from "./views/Drift";
import { Files } from "./views/Files";
import { Findings } from "./views/Findings";
import { Git } from "./views/Git";
import { Live } from "./views/Live";
import { GridProducers } from "./views/GridProducers";
import { GridMappings } from "./views/GridMappings";
import { Settings } from "./views/Settings";

export type View = "findings" | "settings" | "files" | "grid" | "mappings" | "drift" | "live" | "git";

/** Where to go: a view, and optionally a cluster, file and line. */
export interface Target {
  view: View;
  cluster?: string;
  path?: string;
  line?: number;
}

const VIEWS: Array<[View, string]> = [
  ["findings", "Findings"],
  ["settings", "Settings"],
  ["files", "Files"],
  ["grid", "Grid producers"],
  ["mappings", "Grid mappings"],
  ["drift", "Drift"],
  ["live", "Live"],
  ["git", "Git"],
];

export function App() {
  const [state, setState] = useState<StateDto>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [target, setTarget] = useState<Target>(() => ({
    view: (VIEWS.find(([v]) => v === initialParams.get("view"))?.[0] ?? "findings") as View,
    cluster: initialParams.get("cluster") ?? undefined,
    path: initialParams.get("path") ?? undefined,
    line: initialParams.has("line") ? Number(initialParams.get("line")) : undefined,
  }));
  const [generation, setGeneration] = useState(0);

  const refresh = useCallback(async () => {
    try {
      setState(await api.state());
      setGeneration((g) => g + 1);
      setError(undefined);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (label: string, fn: () => Promise<{ ok: boolean; message?: string }>) => {
    try {
      const r = await fn();
      setNotice(r.ok ? label : r.message);
      await refresh();
    } catch (e) {
      setNotice((e as Error).message);
    }
  };

  if (error) return <div className="fatal">{error}</div>;
  if (!state) return <div className="loading">Reading the configurations…</div>;
  const cluster = target.cluster ?? state.clusters[0]?.name;

  return (
    <div className="app">
      <header>
        <strong>SmartMet configuration</strong>
        <nav>
          {VIEWS.map(([v, label]) => (
            <button key={v} className={target.view === v ? "active" : ""} onClick={() => setTarget({ view: v, cluster })}>
              {label}
            </button>
          ))}
        </nav>
        <span className="clusters">
          {state.clusters.map((c) => (
            <button
              key={c.name}
              className={c.name === cluster ? "active" : ""}
              title={`branch ${c.branch || "?"}, ${c.changed.length} changed file(s)`}
              onClick={() => setTarget({ ...target, cluster: c.name, path: undefined, line: undefined })}
            >
              {c.name}
              <span className="counts">
                {c.counts.error > 0 && <span className="lv error">{c.counts.error}</span>}
                {c.counts.warning > 0 && <span className="lv warning">{c.counts.warning}</span>}
              </span>
              {c.changed.length > 0 && <span className="dirty" title="uncommitted changes">●</span>}
            </button>
          ))}
        </span>
        <span className="actions">
          <button disabled={!state.canUndo} onClick={() => run("Undone", api.undo)}>Undo</button>
          <button disabled={!state.canRedo} onClick={() => run("Redone", api.redo)}>Redo</button>
          <button onClick={() => run("Read again", api.reload)} title="Read the files again and re-check">Reload</button>
          <span className="user">{state.user}</span>
        </span>
      </header>
      {notice && (
        <div className="notice" onClick={() => setNotice(undefined)}>
          {notice}
        </div>
      )}
      <main>
        {target.view === "findings" && <Findings key={generation} state={state} cluster={cluster} go={setTarget} onChanged={refresh} notify={setNotice} />}
        {target.view === "settings" && cluster && (
          <Settings key={`${generation}-${cluster}`} state={state} cluster={cluster} path={target.path} go={setTarget} onChanged={refresh} notify={setNotice} />
        )}
        {target.view === "files" && cluster && (
          <Files key={`${generation}-${cluster}`} state={state} cluster={cluster} path={target.path} line={target.line} />
        )}
        {target.view === "grid" && cluster && (
          <GridProducers key={`${generation}-${cluster}`} state={state} cluster={cluster} onChanged={refresh} notify={setNotice} />
        )}
        {target.view === "mappings" && cluster && (
          <GridMappings key={`${generation}-${cluster}`} cluster={cluster} onChanged={refresh} notify={setNotice} />
        )}
        {target.view === "drift" && <Drift key={generation} />}
        {target.view === "live" && cluster && <Live key={`${generation}-${cluster}`} cluster={cluster} go={setTarget} />}
        {target.view === "git" && cluster && <Git key={`${generation}-${cluster}`} state={state} cluster={cluster} onChanged={refresh} notify={setNotice} />}
      </main>
    </div>
  );
}
