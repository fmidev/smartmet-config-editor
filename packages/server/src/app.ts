import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import type { AcceptRequest, EditRequest, GridProducerRequest, MappingMergeRequest, MappingPlanRequest } from "./dto.js";
import { UserError, type Workspace } from "./workspace.js";

/**
 * Authentication: either a random token (local use; the URL printed at startup carries it and
 * the UI sends it in a header), or a user name header set by an authenticating reverse proxy
 * (a shared internal host behind a login). Configuration data is served only to /api requests
 * that pass.
 */
export interface AuthOptions {
  token?: string;
  userHeader?: string;
  /** Host header values accepted in token mode (DNS rebinding protection). */
  hosts?: string[];
}

export interface AppOptions {
  workspace: Workspace;
  auth: AuthOptions;
  uiDir?: string;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { workspace, auth } = options;
  const app = Fastify({ logger: false, bodyLimit: 1 << 20 });

  const userOf = (req: FastifyRequest): string | undefined => {
    if (auth.userHeader) {
      const u = req.headers[auth.userHeader.toLowerCase()];
      return typeof u === "string" && u ? u : undefined;
    }
    if (auth.hosts && !auth.hosts.includes(req.headers.host ?? "")) return undefined;
    const token = req.headers["x-editor-token"];
    return auth.token && token === auth.token ? userInfo().username : undefined;
  };

  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith("/api/")) return;
    const user = userOf(req);
    if (!user) return reply.code(401).send({ message: "Not authorised: open the URL the editor printed" });
    (req as FastifyRequest & { user?: string }).user = user;
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof UserError) return reply.code(400).send({ message: err.message });
    return reply.code(500).send({ message: err instanceof Error ? err.message : String(err) });
  });

  const user = (req: FastifyRequest) => (req as FastifyRequest & { user?: string }).user ?? "";
  const q = (req: FastifyRequest) => req.query as Record<string, unknown>;

  app.get("/api/state", async (req) => workspace.state(user(req)));
  app.get("/api/findings", async (req) => workspace.findings(str(q(req).cluster) || undefined));
  app.get("/api/file", async (req) => workspace.file(str(q(req).cluster), str(q(req).path)));
  app.get("/api/module", async (req) => workspace.module(str(q(req).cluster), str(q(req).path)));
  app.get("/api/drift", async () => workspace.drift());
  app.get("/api/git", async (req) => workspace.git(str(q(req).cluster)));
  app.post("/api/live", async (req) => workspace.liveCheck(str((req.body as Record<string, unknown>).cluster)));
  app.get("/api/live", async (req) => workspace.lastLive(str(q(req).cluster)) ?? null);
  app.post("/api/edit", async (req) => workspace.edit(req.body as EditRequest));
  app.get("/api/grid-producers", async (req) => workspace.gridProducers(str(q(req).cluster)));
  app.post("/api/grid-producer", async (req) => workspace.gridProducer(req.body as GridProducerRequest));
  app.get("/api/grid-mappings", async (req) => workspace.gridMappings(str(q(req).cluster)));
  app.post("/api/grid-mappings/plan", async (req) => workspace.planMappings(req.body as MappingPlanRequest));
  app.post("/api/grid-mappings/merge", async (req) => workspace.mergeMappingLines(req.body as MappingMergeRequest));
  app.post("/api/accept", async (req) => workspace.accept(req.body as AcceptRequest, user(req)));
  app.post("/api/undo", async () => workspace.undo(false));
  app.post("/api/redo", async () => workspace.undo(true));
  app.post("/api/reload", async () => {
    workspace.reload();
    return { ok: true };
  });
  app.post("/api/commit", async (req) => {
    const b = req.body as Record<string, unknown>;
    return workspace.commit(str(b.cluster), str(b.branch), str(b.message), b.push === true);
  });

  if (options.uiDir && existsSync(options.uiDir)) {
    await app.register(fastifyStatic, { root: options.uiDir, prefix: "/" });
  }
  return app;
}
