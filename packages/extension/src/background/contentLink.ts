import { PORT_CONTENT, type BgToContent, type ContentCommand, type ContentToBg } from "../shared/messages";

type EventMsg = Extract<ContentToBg, { kind: "event" }>;

interface Pending {
  tabId: number;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Keeps one long-lived port per AI tab. Content scripts connect on page load,
 * so a navigation (e.g. "new chat") drops the old port and a fresh "hello" arrives.
 */
class ContentLink {
  private ports = new Map<number, chrome.runtime.Port>();
  private helloAt = new Map<number, number>();
  private pending = new Map<number, Pending>();
  private waiters = new Map<number, Set<() => void>>();
  private eventHandlers = new Set<(tabId: number, e: EventMsg) => void>();
  private connectHandlers = new Set<(tabId: number) => void>();
  private nextId = 1;

  init() {
    chrome.runtime.onConnect.addListener((port) => {
      if (port.name !== PORT_CONTENT) return;
      const tabId = port.sender?.tab?.id;
      if (tabId == null) return;
      this.ports.set(tabId, port);
      port.onMessage.addListener((msg: ContentToBg) => this.onMessage(tabId, msg));
      port.onDisconnect.addListener(() => {
        if (this.ports.get(tabId) !== port) return;
        this.ports.delete(tabId);
        for (const [id, p] of this.pending) {
          if (p.tabId !== tabId) continue;
          clearTimeout(p.timer);
          this.pending.delete(id);
          p.reject(new Error("The tab navigated away or was closed"));
        }
      });
    });
  }

  private onMessage(tabId: number, msg: ContentToBg) {
    if (msg.kind === "hello") {
      this.helloAt.set(tabId, Date.now());
      this.waiters.get(tabId)?.forEach((w) => w());
      this.waiters.delete(tabId);
      this.connectHandlers.forEach((h) => h(tabId));
    } else if (msg.kind === "res") {
      const p = this.pending.get(msg.reqId);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(msg.reqId);
      msg.ok ? p.resolve(msg.result) : p.reject(new Error(msg.error));
    } else if (msg.kind === "event") {
      this.eventHandlers.forEach((h) => h(tabId, msg));
    }
  }

  onEvent(fn: (tabId: number, e: EventMsg) => void) {
    this.eventHandlers.add(fn);
  }
  onConnect(fn: (tabId: number) => void) {
    this.connectHandlers.add(fn);
  }

  isConnected(tabId: number) {
    return this.ports.has(tabId);
  }

  /** Resolve once the tab's content script says hello after `since`. */
  waitForHello(tabId: number, since: number, timeoutMs = 25000): Promise<void> {
    if ((this.helloAt.get(tabId) ?? 0) > since && this.ports.has(tabId)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const set = this.waiters.get(tabId) ?? new Set();
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        set.delete(done);
        reject(new Error("Tab did not load in time"));
      }, timeoutMs);
      set.add(done);
      this.waiters.set(tabId, set);
    });
  }

  /** Make sure a content script is running in the tab (covers tabs opened before install). */
  async ensureInjected(tabId: number) {
    if (this.ports.has(tabId)) return;
    const since = Date.now();
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    } catch {
      /* not an allowed page */
    }
    await this.waitForHello(tabId, since - 1, 5000).catch(() => undefined);
  }

  request<T>(tabId: number, command: ContentCommand, timeoutMs = 30000): Promise<T> {
    const port = this.ports.get(tabId);
    if (!port) return Promise.reject(new Error("Tab is not connected"));
    const reqId = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`Tab did not respond (${command.cmd})`));
      }, timeoutMs);
      this.pending.set(reqId, { tabId, resolve: resolve as (v: unknown) => void, reject, timer });
      const msg: BgToContent = { kind: "req", reqId, command };
      try {
        port.postMessage(msg);
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }
}

export const contentLink = new ContentLink();
