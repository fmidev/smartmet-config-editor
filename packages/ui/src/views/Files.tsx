import { useEffect, useMemo, useRef, useState } from "react";
import type { FileDto, StateDto } from "@smartmet-config-editor/server/dto";
import { api } from "../api";

export function Files({ state, cluster, path, line }: { state: StateDto; cluster: string; path?: string; line?: number }) {
  const info = state.clusters.find((c) => c.name === cluster)!;
  const list = useMemo(() => [...new Set([...info.roles.map((r) => r.main), ...info.modules.map((m) => m.file)])].sort(), [info]);
  const [selected, setSelected] = useState(path ?? list[0]);
  const [file, setFile] = useState<FileDto>();
  const [error, setError] = useState<string>();
  const target = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    if (!selected) return;
    api.file(cluster, selected).then(setFile, (e: Error) => setError(e.message));
  }, [cluster, selected]);

  useEffect(() => {
    target.current?.scrollIntoView({ block: "center" });
  }, [file]);

  const byLine = new Map<number, FileDto["findings"]>();
  for (const f of file?.findings ?? []) if (f.line) byLine.set(f.line, [...(byLine.get(f.line) ?? []), f]);

  return (
    <section className="split">
      <aside>
        {(path && !list.includes(path) ? [path, ...list] : list).map((f) => (
          <a key={f} className={f === selected ? "active" : ""} onClick={() => setSelected(f)}>
            {f}
          </a>
        ))}
      </aside>
      <div className="content">
        {error && <div className="bad">{error}</div>}
        {file && (
          <>
            <div className="toolbar">
              <strong>{file.path}</strong>
              <span className="muted">
                {file.format}
                {file.module ? `, ${file.module}` : ""} — secret values are shown as &lt;secret&gt;
              </span>
            </div>
            <table className="source">
              <tbody>
                {file.text.split("\n").map((text, i) => {
                  const n = i + 1;
                  const fs = byLine.get(n);
                  const level = fs?.some((f) => f.level === "error") ? "error" : fs?.some((f) => f.level === "warning") ? "warning" : fs ? "notice" : "";
                  return (
                    <tr key={n} ref={n === line ? target : undefined} className={`${level ? `row-${level}` : ""} ${n === line ? "current" : ""}`}>
                      <td className="ln">{n}</td>
                      <td>
                        <pre>{text}</pre>
                        {fs?.map((f, k) => (
                          <div key={k} className={`lv-text ${f.level}`}>
                            {f.rule}: {f.message}
                          </div>
                        ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}
      </div>
    </section>
  );
}
