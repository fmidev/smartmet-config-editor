import { useEffect, useState } from "react";
import type { GitDto, StateDto } from "@smartmet-config-editor/server/dto";
import { api } from "../api";

export function Git({ state, cluster, onChanged, notify }: { state: StateDto; cluster: string; onChanged: () => Promise<void>; notify: (s: string) => void }) {
  const [git, setGit] = useState<GitDto>();
  const [branch, setBranch] = useState("");
  const [message, setMessage] = useState("");
  const [push, setPush] = useState(false);
  useEffect(() => {
    void api.git(cluster).then((g) => {
      setGit(g);
      setBranch(["main", "master"].includes(g.branch) ? `config-${new Date().toISOString().slice(0, 10)}-${state.user}` : g.branch);
    });
  }, [cluster, state.user]);
  if (!git) return null;
  return (
    <section>
      <div className="toolbar">
        <strong>{cluster}</strong> <span className="muted">on branch {git.branch}</span>
      </div>
      <form
        className="commit"
        onSubmit={(e) => {
          e.preventDefault();
          void api.commit(cluster, branch, message, push).then(async (r) => {
            notify(r.message);
            if (r.ok) setMessage("");
            await onChanged();
          });
        }}
      >
        <label>
          Branch <input value={branch} onChange={(e) => setBranch(e.target.value)} />
        </label>
        <label className="wide">
          Message <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="What changed and why" />
        </label>
        {state.allowPush && (
          <label>
            <input type="checkbox" checked={push} onChange={(e) => setPush(e.target.checked)} /> push
          </label>
        )}
        <button type="submit" disabled={!message.trim()}>
          Commit the editor's changes
        </button>
      </form>
      <h3>Changed files</h3>
      <pre className="status">{git.status.join("\n") || "none"}</pre>
      <h3>Changes (secret values masked)</h3>
      <pre className="diff">
        {git.diff.split("\n").map((l, i) => (
          <div key={i} className={l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : ""}>
            {l}
          </div>
        ))}
      </pre>
      <h3>Recent commits</h3>
      <pre className="status">{git.log.join("\n")}</pre>
    </section>
  );
}
