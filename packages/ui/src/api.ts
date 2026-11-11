import type {
  AcceptRequest,
  DriftDto,
  EditRequest,
  EditResult,
  FileDto,
  FindingDto,
  GitDto,
  GridProducerRequest,
  GridMappingsDto,
  MappingMergeRequest,
  MappingPlanDto,
  MappingPlanRequest,
  GridProducersDto,
  ModuleDto,
  StateDto,
} from "@smartmet-config-editor/server/dto";

/** Fragment parameters: the token once, and optionally view, cluster, path and line. */
export const initialParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));

/** The token comes in the URL fragment once, then lives in this tab's session storage. */
function token(): string {
  const m = /token=([\w-]+)/.exec(window.location.hash);
  if (m) {
    try {
      sessionStorage.setItem("smce-token", m[1]);
    } catch {
      // storage unavailable: keep using the fragment
    }
    history.replaceState(null, "", window.location.pathname);
    return m[1];
  }
  try {
    return sessionStorage.getItem("smce-token") ?? "";
  } catch {
    return "";
  }
}

const TOKEN = token();

async function call<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: { "x-editor-token": TOKEN, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await r.json()) as T & { message?: string };
  if (!r.ok) throw new Error(data.message ?? `${r.status}`);
  return data;
}

const enc = encodeURIComponent;

export const api = {
  state: () => call<StateDto>("GET", "/api/state"),
  findings: () => call<FindingDto[]>("GET", "/api/findings"),
  file: (cluster: string, path: string) => call<FileDto>("GET", `/api/file?cluster=${enc(cluster)}&path=${enc(path)}`),
  module: (cluster: string, path: string) => call<ModuleDto>("GET", `/api/module?cluster=${enc(cluster)}&path=${enc(path)}`),
  drift: () => call<DriftDto[]>("GET", "/api/drift"),
  git: (cluster: string) => call<GitDto>("GET", `/api/git?cluster=${enc(cluster)}`),
  edit: (req: EditRequest) => call<EditResult>("POST", "/api/edit", req),
  undo: () => call<EditResult>("POST", "/api/undo"),
  redo: () => call<EditResult>("POST", "/api/redo"),
  gridMappings: (cluster: string) => call<GridMappingsDto>("GET", `/api/grid-mappings?cluster=${enc(cluster)}`),
  planMappings: (req: MappingPlanRequest) => call<MappingPlanDto>("POST", "/api/grid-mappings/plan", req),
  mergeMappings: (req: MappingMergeRequest) => call<EditResult>("POST", "/api/grid-mappings/merge", req),
  gridProducers: (cluster: string) => call<GridProducersDto>("GET", `/api/grid-producers?cluster=${enc(cluster)}`),
  gridProducer: (req: GridProducerRequest) => call<EditResult>("POST", "/api/grid-producer", req),
  accept: (req: AcceptRequest) => call<EditResult>("POST", "/api/accept", req),
  live: (cluster: string) => call<FindingDto[]>("POST", "/api/live", { cluster }),
  lastLive: (cluster: string) => call<FindingDto[] | null>("GET", `/api/live?cluster=${enc(cluster)}`),
  reload: () => call<{ ok: boolean }>("POST", "/api/reload"),
  commit: (cluster: string, branch: string, message: string, push: boolean) =>
    call<{ ok: boolean; message: string }>("POST", "/api/commit", { cluster, branch, message, push }),
};
