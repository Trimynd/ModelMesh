import type { ConsentRequest, ProviderInfo, Run } from "@bmcp/protocol";
import { DEFAULT_SETTINGS, type BridgeStatus, type Settings, type UiState } from "../shared/messages";

const HISTORY_KEY = "bmcp.history";
const SETTINGS_KEY = "bmcp.settings";
const MAX_HISTORY = 50;

type Listener = (s: UiState) => void;

/** Single source of truth in the service worker. Persists settings + run history. */
class Store {
  state: UiState = {
    providers: [],
    runs: [],
    consents: [],
    bridge: { status: "disabled" },
    settings: { ...DEFAULT_SETTINGS },
  };
  private listeners = new Set<Listener>();
  private scheduled = false;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  ready: Promise<void>;

  constructor() {
    this.ready = this.load();
  }

  private async load() {
    const data = await chrome.storage.local.get([HISTORY_KEY, SETTINGS_KEY]);
    this.state.settings = { ...DEFAULT_SETTINGS, ...((data[SETTINGS_KEY] ?? {}) as object) };
    const runs = (data[HISTORY_KEY] ?? []) as Run[];
    // anything that was mid-flight when the worker died is now over
    for (const r of runs) {
      r.threadId ??= r.id;
      if (["running", "judging", "awaiting_consent"].includes(r.state)) r.state = "partial";
      if (r.judge?.state === "running") r.judge.state = "error";
      for (const res of Object.values(r.results)) {
        if (!["completed", "error", "cancelled"].includes(res.state)) {
          res.state = "error";
          res.error = "Interrupted";
        }
      }
    }
    this.state.runs = runs;
    this.emit();
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  /** Coalesce bursts of updates (streaming tokens) into one broadcast per frame. */
  emit() {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => {
      this.scheduled = false;
      for (const l of this.listeners) l(this.state);
    }, 120);
  }

  setProviders(p: ProviderInfo[]) {
    this.state.providers = p;
    this.emit();
  }

  setBridge(status: BridgeStatus, detail?: string, client?: string) {
    this.state.bridge = { status, detail, client };
    this.emit();
  }

  async updateSettings(patch: Partial<Settings>) {
    this.state.settings = { ...this.state.settings, ...patch };
    await chrome.storage.local.set({ [SETTINGS_KEY]: this.state.settings });
    this.emit();
  }

  getRun(id: string) {
    return this.state.runs.find((r) => r.id === id);
  }

  addRun(run: Run) {
    this.state.runs = [run, ...this.state.runs].slice(0, MAX_HISTORY);
    this.touchRun();
  }

  /** Call after mutating a run in place. */
  touchRun() {
    this.state.runs = [...this.state.runs];
    this.emit();
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => chrome.storage.local.set({ [HISTORY_KEY]: this.state.runs }), 800);
  }

  deleteRun(id: string) {
    this.state.runs = this.state.runs.filter((r) => r.id !== id);
    this.touchRun();
  }

  clearHistory() {
    this.state.runs = this.state.runs.filter((r) => ["running", "judging", "awaiting_consent"].includes(r.state));
    this.touchRun();
  }

  setConsents(c: ConsentRequest[]) {
    this.state.consents = c;
    chrome.action.setBadgeText({ text: c.length ? String(c.length) : "" });
    chrome.action.setBadgeBackgroundColor({ color: "#f59e0b" });
    this.emit();
  }
}

export const store = new Store();
