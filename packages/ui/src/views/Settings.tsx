import { useEffect, useMemo, useState } from "react";
import type { LiteralDto, ModuleDto, SettingRowDto, StateDto } from "@smartmet-config-editor/server/dto";
import { api } from "../api";
import type { Target } from "../App";

/** The value to write for the text typed into a setting of this type. */
export function toLiteral(type: string | undefined, text: string, current?: string): LiteralDto {
  const t = text.trim();
  const kind = type === "oneOf" || !type ? guess(t, current) : type;
  switch (kind) {
    case "int":
    case "int64": {
      const n = Number(t.replace(/L$/, ""));
      if (!Number.isInteger(n)) throw new Error(`${t} is not an integer`);
      return { type: kind, value: n };
    }
    case "float": {
      const n = Number(t);
      if (!Number.isFinite(n)) throw new Error(`${t} is not a number`);
      return { type: "float", value: n };
    }
    case "bool":
      if (!/^(true|false)$/i.test(t)) throw new Error("Write true or false");
      return { type: "bool", value: /^true$/i.test(t) };
    case "array": {
      const inner = t.replace(/^\[|\]$/g, "").trim();
      if (!inner) return { type: "array", items: [] };
      return {
        type: "array",
        items: inner.split(",").map((p) => {
          const v = p.trim();
          if (/^".*"$/.test(v)) return { type: "string", value: JSON.parse(v) as string };
          if (/^-?\d+$/.test(v)) return { type: "int", value: Number(v) };
          if (/^-?\d*\.\d+$/.test(v)) return { type: "float", value: Number(v) };
          if (/^(true|false)$/.test(v)) return { type: "bool", value: v === "true" };
          return { type: "string", value: v };
        }),
      };
    }
    default:
      return { type: "string", value: /^".*"$/.test(t) ? (JSON.parse(t) as string) : text };
  }
}

function guess(t: string, current?: string): string {
  if (t.startsWith("[")) return "array";
  if (/^-?\d+L$/.test(t)) return "int64";
  if (/^-?\d+$/.test(t) && !(current ?? "").startsWith('"')) return "int";
  if (/^-?\d*\.\d+$/.test(t)) return "float";
  if (/^(true|false)$/.test(t)) return "bool";
  return "string";
}

const EDITABLE = new Set(["int", "int64", "float", "bool", "string", "array", "oneOf"]);

function Row({
  row,
  module,
  others,
  apply,
}: {
  row: SettingRowDto;
  module: ModuleDto;
  others: string[];
  apply: (row: SettingRowDto, op: "set" | "remove", text: string, also: string[], hosts?: string[]) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [also, setAlso] = useState<string[]>([]);
  const [hosts, setHosts] = useState<string[]>([]);
  const editable = module.format === "libconfig" && !row.removed && EDITABLE.has(row.type ?? "") && row.kind !== "group";
  // The value column already says when a default applies.
  const findings = row.findings.filter((f) => f.rule !== "default-used");
  const levels = findings.map((f) => f.level);
  const level = levels.includes("error") ? "error" : levels.includes("warning") ? "warning" : levels.length ? "notice" : "";
  return (
    <>
      <tr className={`${row.unknown ? "unknown" : ""} ${row.removed ? "removed" : ""} ${level ? `row-${level}` : ""}`}>
        <td className="name" style={{ paddingLeft: `${0.5 + row.depth * 1.2}rem` }} title={row.doc}>
          {row.path.split(".").at(-1)}
          {row.mandatory && <span className="tag">mandatory</span>}
          {row.hostOverride && <span className="tag" title="May be set per host in overrides">per host</span>}
          {row.unknown && <span className="tag bad">not in schema</span>}
          {row.removed && <span className="tag bad">removed</span>}
          {row.deprecated && <span className="tag">deprecated</span>}
        </td>
        <td className="type">
          {row.type}
          {row.unit ? ` (${row.unit})` : ""}
        </td>
        <td className="value">
          {row.value !== undefined ? (
            <code>{row.value}</code>
          ) : row.default !== undefined ? (
            <span className="default" title="Not set: the module uses its default">default {row.default}</span>
          ) : (
            <span className="muted">not set</span>
          )}
          {row.hostValues && (
            <div className="hosts">
              {Object.entries(row.hostValues).map(([h, v]) => (
                <span key={h}>
                  {h}: <code>{v || "(base)"}</code>
                </span>
              ))}
            </div>
          )}
        </td>
        <td className="doc">
          {row.doc}
          {row.removed && <div className="bad">{row.removed}</div>}
          {row.deprecated && <div>{row.deprecated}</div>}
          {row.enum && <div className="muted">one of {row.enum.map((e) => JSON.stringify(e)).join(", ")}</div>}
          {findings.map((f, i) => (
            <div key={i} className={`lv-text ${f.level}`}>
              {f.message}
            </div>
          ))}
        </td>
        <td className="ops">
          {editable && (
            <button
              onClick={() => {
                setText(row.secret ? "" : (row.value ?? (row.default && row.default.length < 60 && !/ /.test(row.default) ? row.default : "")));
                setEditing(!editing);
              }}
            >
              {row.value === undefined ? "Set" : "Edit"}
            </button>
          )}
          {module.format === "libconfig" && row.value !== undefined && (row.default !== undefined || row.unknown || row.removed) && (
            <button title={row.default ? `Remove: the default ${row.default} applies` : "Remove the setting"} onClick={() => apply(row, "remove", "", also)}>
              {row.default !== undefined ? "Use default" : "Remove"}
            </button>
          )}
        </td>
      </tr>
      {editing && (
        <tr className="editor">
          <td colSpan={5}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void apply(row, "set", text, hosts.length ? [] : also, hosts).then(() => setEditing(false));
              }}
            >
              {row.type === "bool" ? (
                <select value={text} onChange={(e) => setText(e.target.value)}>
                  <option>true</option>
                  <option>false</option>
                </select>
              ) : row.enum ? (
                <select value={text} onChange={(e) => setText(e.target.value)}>
                  {row.enum.map((v) => (
                    <option key={String(v)} value={typeof v === "string" ? JSON.stringify(v) : String(v)}>
                      {String(v)}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  autoFocus
                  type={row.secret ? "password" : "text"}
                  placeholder={row.secret ? "new value (the current one is never shown)" : ""}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  size={Math.min(80, Math.max(20, text.length + 4))}
                />
              )}
              {row.hostOverride && module.hosts && module.hosts.length > 0 && (
                <span className="also-apply" title="Set the value in overrides for these hosts only">
                  only on
                  {module.hosts.map((h) => (
                    <label key={h}>
                      <input type="checkbox" checked={hosts.includes(h)} onChange={(e) => setHosts(e.target.checked ? [...hosts, h] : hosts.filter((x) => x !== h))} />
                      {h}
                    </label>
                  ))}
                </span>
              )}
              {others.length > 0 && hosts.length === 0 && (
                <span className="also-apply">
                  also in
                  {others.map((c) => (
                    <label key={c}>
                      <input
                        type="checkbox"
                        checked={also.includes(c)}
                        onChange={(e) => setAlso(e.target.checked ? [...also, c] : also.filter((x) => x !== c))}
                      />
                      {c}
                    </label>
                  ))}
                </span>
              )}
              <button type="submit">Save</button>
              <button type="button" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </form>
          </td>
        </tr>
      )}
    </>
  );
}

export function Settings({
  state,
  cluster,
  path,
  go,
  onChanged,
  notify,
}: {
  state: StateDto;
  cluster: string;
  path?: string;
  go: (t: Target) => void;
  onChanged: () => Promise<void>;
  notify: (s: string) => void;
}) {
  const info = state.clusters.find((c) => c.name === cluster)!;
  const files = useMemo(() => {
    const mains = info.roles.map((r) => r.main);
    return [...info.modules].sort((a, b) => Number(mains.includes(b.file)) - Number(mains.includes(a.file)) || a.id.localeCompare(b.id) || a.file.localeCompare(b.file));
  }, [info]);
  const selected = path ?? files[0]?.file;
  // Files of one module together (sputnik has a file per host).
  const groups = useMemo(() => {
    const map = new Map<string, typeof files>();
    for (const m of files) map.set(m.id, [...(map.get(m.id) ?? []), m]);
    return [...map.entries()];
  }, [files]);
  const [module, setModule] = useState<ModuleDto>();
  const [filter, setFilter] = useState("");
  const [onlySet, setOnlySet] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!selected) return;
    setModule(undefined);
    api.module(cluster, selected).then(setModule, (e: Error) => setError(e.message));
  }, [cluster, selected]);

  // Clusters that have the same file: an edit can be applied to them too.
  const others = state.clusters.filter((c) => c.name !== cluster && c.modules.some((m) => m.file === selected)).map((c) => c.name);

  const apply = async (row: SettingRowDto, op: "set" | "remove", text: string, also: string[], hosts?: string[]) => {
    try {
      const file = await api.file(cluster, selected!);
      const literal = op === "set" ? toLiteral(row.type, text, row.value) : undefined;
      const r = await api.edit({ cluster, path: selected!, hash: file.hash, op, setting: row.path, literal, alsoClusters: also, hosts: hosts?.length ? hosts : undefined });
      notify(r.ok ? `Saved ${row.path} in ${r.changed.map((c) => `${c.cluster}/${c.path}`).join(", ")}` : (r.message ?? "Not saved"));
      await onChanged();
    } catch (e) {
      notify((e as Error).message);
    }
  };

  const rows = (module?.rows ?? []).filter(
    (r) => (!onlySet || r.value !== undefined || r.findings.some((f) => f.rule !== "default-used")) && (!filter || `${r.path} ${r.doc ?? ""}`.toLowerCase().includes(filter.toLowerCase())),
  );

  return (
    <section className="split">
      <aside>
        {groups.map(([id, list]) =>
          list.length <= 2 ? (
            list.map((m) => (
              <a key={m.file} className={m.file === selected ? "active" : ""} onClick={() => go({ view: "settings", cluster, path: m.file })} title={m.via}>
                <span className="module">{m.id}</span>
                <span className="muted">{m.file}</span>
              </a>
            ))
          ) : (
            <details key={id} open={list.some((m) => m.file === selected)}>
              <summary>
                <span className="module">{id}</span> <span className="muted">{list.length} files</span>
              </summary>
              {list.map((m) => (
                <a key={m.file} className={m.file === selected ? "active" : ""} onClick={() => go({ view: "settings", cluster, path: m.file })} title={m.via}>
                  <span className="muted">{m.file}</span>
                </a>
              ))}
            </details>
          ),
        )}
      </aside>
      <div className="content">
        {error && <div className="bad">{error}</div>}
        {module && (
          <>
            <div className="toolbar">
              <strong>{module.file}</strong>
              <span className="muted">
                {module.module}
                {module.schema ? "" : " — no schema: only the settings in the file are shown"}
                {module.format !== "libconfig" ? " — grid-files format: read only" : ""}
              </span>
              <input placeholder="Filter settings" value={filter} onChange={(e) => setFilter(e.target.value)} />
              <label>
                <input type="checkbox" checked={onlySet} onChange={(e) => setOnlySet(e.target.checked)} /> only set or with findings
              </label>
              <a onClick={() => go({ view: "files", cluster, path: module.file })}>view file</a>
            </div>
            {module.schema?.doc && <p className="muted">{module.schema.doc}</p>}
            <table className="settings">
              <thead>
                <tr>
                  <th>Setting</th>
                  <th>Type</th>
                  <th>Value</th>
                  <th>Description and findings</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <Row key={r.path} row={r} module={module} others={others} apply={apply} />
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </section>
  );
}
