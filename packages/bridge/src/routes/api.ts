import { Router, type NextFunction, type Request, type Response } from "express";
import { BmcpError } from "@bmcp/protocol";
import type { BridgeConfig } from "../config";
import { safeEq } from "../services/extensionLink";
import type { BmcpApi } from "../services/runService";

/** Local REST API: for scripts, CI, and the MCP server when it runs in a separate process. */
export function apiRouter(api: BmcpApi, cfg: BridgeConfig) {
  const r = Router();

  r.use((req: Request, res: Response, next: NextFunction) => {
    const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    if (!cfg.token || !safeEq(token, cfg.token)) return res.status(401).json({ error: { message: "Missing or invalid token (see ~/.bmcp/bridge.json)" } });
    next();
  });

  const wrap = (fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
    try {
      res.json(await fn(req));
    } catch (e) {
      const code = e instanceof BmcpError ? e.code : -32603;
      res.status(code === -32008 ? 503 : 400).json({ error: { code, message: (e as Error).message } });
    }
  };

  r.get("/status", wrap(() => api.status()));
  r.get("/providers", wrap(() => api.providers()));
  r.post("/runs", wrap(async (req) => {
    const run = await api.createRun({ ...req.body, client: req.body.client ?? "HTTP client" });
    return req.body.wait ? api.waitRun(run.id, Number(req.body.timeoutMs ?? 300_000)) : run;
  }));
  r.get("/runs/:id", wrap((req) => api.getRun(String(req.params.id))));
  r.post("/runs/:id/wait", wrap((req) => api.waitRun(String(req.params.id), Number(req.body?.timeoutMs ?? 300_000))));
  r.post("/runs/:id/cancel", wrap((req) => api.cancelRun(String(req.params.id))));
  return r;
}
