import { Methods } from "@bmcp/protocol";
import type { ExtensionLink } from "./extensionLink";

export type Family = "chatgpt" | "gemini" | "deepseek" | "claude";

export interface AskInput {
  prompt: string;
  providers?: Family[];
  judge?: Family | "auto" | "none";
  newChat?: boolean;
  continueRunId?: string; // follow-up in the same conversations
  client?: string;
}

/** Everything an agent can do with BMCP. Implemented locally (over the extension link) or remotely (HTTP). */
export interface BmcpApi {
  status(): Promise<{ extension: boolean }>;
  providers(): Promise<unknown>;
  createRun(input: AskInput): Promise<{ id: string }>;
  getRun(id: string): Promise<unknown>;
  waitRun(id: string, timeoutMs: number): Promise<unknown>;
  cancelRun(id: string): Promise<unknown>;
}

export class LocalApi implements BmcpApi {
  constructor(private link: ExtensionLink) {}
  async status() { return { extension: this.link.connected }; }
  providers() { return this.link.request(Methods.providersList, {}); }
  createRun(i: AskInput) { return this.link.request<{ id: string }>(Methods.runsCreate, { ...i, providers: i.providers ?? [] }); }
  getRun(id: string) { return this.link.request(Methods.runsGet, { runId: id }); }
  waitRun(id: string, timeoutMs: number) { return this.link.request(Methods.runsWait, { runId: id, timeoutMs }, timeoutMs + 10_000); }
  cancelRun(id: string) { return this.link.request(Methods.runsCancel, { runId: id }); }
}

/** Used when another bridge process already owns the port (e.g. `serve` is running in a terminal). */
export class RemoteApi implements BmcpApi {
  constructor(private base: string, private token: string) {}
  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as T & { error?: { message: string } };
    if (!res.ok) throw new Error(json.error?.message ?? `HTTP ${res.status}`);
    return json;
  }
  status() { return this.call<{ extension: boolean }>("GET", "/api/status"); }
  providers() { return this.call("GET", "/api/providers"); }
  createRun(i: AskInput) { return this.call<{ id: string }>("POST", "/api/runs", i); }
  getRun(id: string) { return this.call("GET", `/api/runs/${id}`); }
  waitRun(id: string, timeoutMs: number) { return this.call("POST", `/api/runs/${id}/wait`, { timeoutMs }); }
  cancelRun(id: string) { return this.call("POST", `/api/runs/${id}/cancel`); }
}
