import { useEffect, useMemo, useState } from "react";
import type { DriftDto } from "@smartmet-config-editor/server/dto";
import { api } from "../api";

export function Drift() {
  const [drift, setDrift] = useState<DriftDto[]>([]);
  const [file, setFile] = useState("");
  const [text, setText] = useState("");
  useEffect(() => {
    void api.drift().then(setDrift);
  }, []);
  const files = useMemo(() => [...new Set(drift.map((d) => d.path))], [drift]);
  const clusters = useMemo(() => [...new Set(drift.flatMap((d) => Object.keys(d.values)))].sort(), [drift]);
  const shown = drift.filter((d) => (!file || d.path === file) && (!text || d.setting.toLowerCase().includes(text.toLowerCase())));
  return (
    <section>
      <div className="toolbar">
        <select value={file} onChange={(e) => setFile(e.target.value)}>
          <option value="">every file ({drift.length} differences)</option>
          {files.map((f) => (
            <option key={f} value={f}>
              {f} ({drift.filter((d) => d.path === f).length})
            </option>
          ))}
        </select>
        <input placeholder="Filter settings" value={text} onChange={(e) => setText(e.target.value)} />
        <span className="muted">Settings that differ between clusters in files with the same name. Missing = not set.</span>
      </div>
      <table className="drift">
        <thead>
          <tr>
            <th>File</th>
            <th>Setting</th>
            {clusters.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.slice(0, 2000).map((d) => (
            <tr key={`${d.path}|${d.setting}`}>
              <td className="muted">{d.path}</td>
              <td>{d.setting}</td>
              {clusters.map((c) => (
                <td key={c}>{d.values[c] === null || d.values[c] === undefined ? <span className="muted">missing</span> : <code>{d.values[c]}</code>}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length > 2000 && <p className="muted">Showing 2000 of {shown.length}; choose a file.</p>}
    </section>
  );
}
