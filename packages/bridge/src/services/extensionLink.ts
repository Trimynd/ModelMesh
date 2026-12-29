import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { BMCP_PROTOCOL_VERSION, BmcpError, ErrorCodes, Methods, type JsonRpcMessage, type JsonRpcRequest } from "@bmcp/protocol";
import { log, saveConfig, type BridgeConfig } from "../config";

/** The one live, authenticated connection to the browser extension. */
export class ExtensionLink {
  private socket: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  pairingCode: string = String(randomInt(0, 1_000_000)).padStart(6, "0");
  private pairingExpires = Date.now() + 10 * 60_000;

  constructor(private cfg: BridgeConfig) {}

  get connected() {
    return !!this.socket && this.socket.readyState === WebSocket.OPEN;
  }

  newPairingCode() {
    this.pairingCode = String(randomInt(0, 1_000_000)).padStart(6, "0");
    this.pairingExpires = Date.now() + 10 * 60_000;
    return this.pairingCode;
  }

  attach(wss: WebSocketServer) {
    wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
      const origin = req.headers.origin ?? "";
      // Only a browser extension may connect: blocks any website from driving the bridge.
      if (!origin.startsWith("chrome-extension://") || (this.cfg.extensionOrigin && origin !== this.cfg.extensionOrigin)) {
        log("rejected connection from origin", origin || "(none)");
        ws.close(1008, "origin not allowed");
        return;
      }
      let authed = false;
      ws.on("message", (raw) => {
        let msg: JsonRpcMessage;
        try { msg = JSON.parse(String(raw)); } catch { return; }
        if (!authed) return this.handshake(ws, origin, msg, () => { authed = true; });
        if ("id" in msg && !("method" in msg)) {
          const p = this.pending.get(Number(msg.id));
          if (!p) return;
          clearTimeout(p.timer);
          this.pending.delete(Number(msg.id));
          "error" in msg ? p.reject(new BmcpError(msg.error.code, msg.error.message)) : p.resolve(msg.result);
        }
      });
      ws.on("close", () => {
        if (this.socket === ws) {
          this.socket = null;
          log("extension disconnected");
          for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new BmcpError(ErrorCodes.extensionOffline, "Extension disconnected")); this.pending.delete(id); }
        }
      });
    });
  }

  private handshake(ws: WebSocket, origin: string, msg: JsonRpcMessage, ok: () => void) {
    if (!("method" in msg) || !("id" in msg)) return;
    const reply = (body: object) => ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...body }));
    const p = (msg.params ?? {}) as Record<string, string>;
    if (msg.method === Methods.pair) {
      if (Date.now() > this.pairingExpires || !safeEq(p.code ?? "", this.pairingCode)) {
        reply({ error: { code: ErrorCodes.notPaired, message: "Wrong or expired pairing code" } });
        return ws.close();
      }
      this.cfg.token = randomBytes(32).toString("hex");
      this.cfg.extensionOrigin = origin;
      saveConfig(this.cfg);
      this.newPairingCode();
      log("paired with", origin);
      reply({ result: { token: this.cfg.token } });
      return ws.close();
    }
    if (msg.method === Methods.initialize) {
      if (!this.cfg.token || !safeEq(p.token ?? "", this.cfg.token)) {
        reply({ error: { code: ErrorCodes.notPaired, message: "Not paired" } });
        return ws.close();
      }
      this.socket?.close();
      this.socket = ws;
      ok();
      log("extension connected");
      return reply({ result: { protocolVersion: BMCP_PROTOCOL_VERSION, bridge: { name: "bmcp-bridge", version: "0.1.0" } } });
    }
    reply({ error: { code: ErrorCodes.notPaired, message: "Handshake required" } });
    ws.close();
  }

  request<T>(method: string, params: unknown, timeoutMs = 30_000): Promise<T> {
    if (!this.connected) {
      return Promise.reject(new BmcpError(ErrorCodes.extensionOffline, "BMCP extension is not connected. Open Chrome with the extension installed and paired"));
    }
    const id = this.nextId++;
    const msg: JsonRpcRequest = { jsonrpc: "2.0", id, method, params };
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new BmcpError(-32000, `Extension timed out (${method})`)); }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.socket!.send(JSON.stringify(msg));
    });
  }
}

export function safeEq(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
