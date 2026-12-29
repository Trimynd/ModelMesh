import {
  BMCP_PROTOCOL_VERSION,
  BmcpError,
  ErrorCodes,
  Methods,
  isRequest,
  isResponse,
  type JsonRpcMessage,
  type JsonRpcRequest,
  type PairResult,
  type ProviderFamily,
  type Run,
} from "@bmcp/protocol";
import { providers } from "./providers";
import { runs } from "./runs";
import { store } from "./store";

/**
 * Connects the extension (Broker) to the local BMCP bridge over ws://127.0.0.1.
 * The bridge only accepts connections from a chrome-extension:// origin that holds the paired token.
 */
class BridgeClient {
  private ws: WebSocket | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private keepalive: ReturnType<typeof setInterval> | null = null;
  private backoff = 2000;

  init() {
    chrome.alarms.create("bmcp-bridge", { periodInMinutes: 1 });
    chrome.alarms.onAlarm.addListener((a) => a.name === "bmcp-bridge" && this.connect());
    this.connect();
  }

  private url() {
    return `ws://127.0.0.1:${store.state.settings.bridgePort}/ext`;
  }

  connect() {
    const { bridgeEnabled, bridgeToken } = store.state.settings;
    if (!bridgeEnabled) return store.setBridge("disabled");
    if (!bridgeToken) return store.setBridge("unpaired", "Run `npx @bmcp/bridge serve` and enter the pairing code");
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;

    store.setBridge("connecting");
    const ws = new WebSocket(this.url());
    this.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({
        jsonrpc: "2.0",
        id: "init",
        method: Methods.initialize,
        params: { protocolVersion: BMCP_PROTOCOL_VERSION, token: bridgeToken, broker: { name: "bmcp-extension", version: chrome.runtime.getManifest().version } },
      }));
    };
    ws.onmessage = (ev) => this.onMessage(ws, ev.data as string);
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      if (this.keepalive) clearInterval(this.keepalive);
      if (store.state.bridge.status !== "unpaired" && store.state.settings.bridgeEnabled) {
        store.setBridge("offline", "Bridge not running. Start it with `npx @bmcp/bridge serve`");
      }
      this.scheduleRetry();
    };
    ws.onerror = () => ws.close();
  }

  private scheduleRetry() {
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, 30_000);
  }

  private async onMessage(ws: WebSocket, data: string) {
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (isResponse(msg) && msg.id === "init") {
      if ("error" in msg) {
        if (msg.error.code === ErrorCodes.notPaired) {
          await store.updateSettings({ bridgeToken: null });
          store.setBridge("unpaired", "Pairing expired. Enter a new code");
        } else store.setBridge("offline", msg.error.message);
        ws.close();
        return;
      }
      this.backoff = 2000;
      store.setBridge("connected", undefined, "Bridge");
      // keep the service worker and socket alive
      this.keepalive = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ jsonrpc: "2.0", method: Methods.ping })), 20_000);
      return;
    }
    if (!isRequest(msg)) return;
    const reply = (body: object) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...body }));
    try {
      reply({ result: await this.handle(msg) });
    } catch (e) {
      const err = e instanceof BmcpError ? e : new BmcpError(-32603, (e as Error).message);
      reply({ error: { code: err.code, message: err.message } });
    }
  }

  private async handle(req: JsonRpcRequest): Promise<unknown> {
    const p = (req.params ?? {}) as Record<string, unknown>;
    switch (req.method) {
      case Methods.providersList:
        return providers.list();
      case Methods.runsCreate: {
        const run = await runs.create({
          prompt: String(p.prompt ?? ""),
          providers: (p.providers as ProviderFamily[]) ?? [],
          options: {
            judge: (p.judge as ProviderFamily | "auto" | "none") ?? "auto",
            newChat: p.newChat !== false,
            continueRunId: p.continueRunId ? String(p.continueRunId) : undefined,
          },
          origin: { kind: "agent", client: String(p.client ?? "MCP client") },
        });
        return slim(run);
      }
      case Methods.runsGet: {
        const run = store.getRun(String(p.runId));
        if (!run) throw new BmcpError(ErrorCodes.runNotFound, "Run not found");
        return slim(run);
      }
      case Methods.runsWait:
        return slim(await runs.wait(String(p.runId), Number(p.timeoutMs ?? 300_000)));
      case Methods.runsCancel:
        runs.cancel(String(p.runId));
        return { ok: true };
      default:
        throw new BmcpError(-32601, `Unknown method ${req.method}`);
    }
  }

  /** Pair with a running bridge using the 6-digit code it printed. */
  pair(code: string, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ext`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error("Bridge not reachable. Is `npx @bmcp/bridge serve` running?"));
      }, 6000);
      ws.onopen = () =>
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: "pair", method: Methods.pair, params: { code: code.trim(), extensionVersion: chrome.runtime.getManifest().version } }));
      ws.onmessage = async (ev) => {
        clearTimeout(timer);
        const msg = JSON.parse(ev.data as string) as JsonRpcMessage;
        ws.close();
        if ("error" in msg) return reject(new Error(msg.error.message));
        if ("result" in msg) {
          await store.updateSettings({ bridgeToken: (msg.result as PairResult).token, bridgePort: port, bridgeEnabled: true });
          this.ws?.close();
          this.connect();
          resolve();
        }
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error("Bridge not reachable. Is `npx @bmcp/bridge serve` running?"));
      };
    });
  }

  async unpair() {
    await store.updateSettings({ bridgeToken: null });
    this.ws?.close();
    store.setBridge("unpaired");
  }

  reconnect() {
    this.ws?.close();
    this.connect();
  }
}

/** What agents receive: no internal tab ids. */
function slim(run: Run) {
  return {
    id: run.id,
    state: run.state,
    prompt: run.prompt,
    results: Object.values(run.results).map((r) => ({
      model: r.label,
      family: r.provider,
      state: r.state,
      text: r.text,
      error: r.error,
      totalMs: r.metrics.totalMs,
      confidence: r.confidence,
      untrusted: true,
    })),
    judge: run.judge
      ? { model: run.judge.provider, state: run.judge.state, bestAnswer: run.judge.bestAnswer, agreement: run.judge.agreement, disagreements: run.judge.disagreements, strongest: run.judge.strongest, error: run.judge.error }
      : undefined,
  };
}

export const bridge = new BridgeClient();
