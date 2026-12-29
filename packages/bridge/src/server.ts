import { createServer, type Server } from "node:http";
import express, { type NextFunction, type Request, type Response } from "express";
import { WebSocketServer } from "ws";
import type { BridgeConfig } from "./config";
import { apiRouter } from "./routes/api";
import { ExtensionLink } from "./services/extensionLink";
import { LocalApi } from "./services/runService";

/** HTTP + WebSocket server bound to 127.0.0.1 only. */
export function startServer(cfg: BridgeConfig): Promise<{ server: Server; link: ExtensionLink; api: LocalApi }> {
  const link = new ExtensionLink(cfg);
  const api = new LocalApi(link);
  const app = express();

  // DNS-rebinding + CSRF guard: only loopback hosts, and never a web page origin.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const host = (req.headers.host ?? "").split(":")[0];
    const origin = req.headers.origin;
    if (!["127.0.0.1", "localhost"].includes(host)) return res.status(403).end();
    if (origin && !origin.startsWith("chrome-extension://")) return res.status(403).end();
    next();
  });
  app.use(express.json({ limit: "1mb" }));
  app.get("/health", (_req, res) => res.json({ ok: true, name: "bmcp-bridge", version: "0.1.0", extension: link.connected }));
  app.use("/api", apiRouter(api, cfg));

  const server = createServer(app);
  const wss = new WebSocketServer({ server, path: "/ext" });
  link.attach(wss);

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(cfg.port, "127.0.0.1", () => resolve({ server, link, api }));
  });
}
