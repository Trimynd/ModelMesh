import type { AdapterConfig, AdapterSelectors, ProviderFamily, ProviderInfo, ProviderStatus } from "@bmcp/protocol";
import { ADAPTERS, FAMILIES, familyForUrl } from "../adapters";
import type { ProbeResult } from "../shared/messages";
import { contentLink } from "./contentLink";
import { store } from "./store";

const OVERRIDES_KEY = "bmcp.adapterOverrides";
type Overrides = Partial<Record<ProviderFamily, Partial<Record<keyof AdapterSelectors, string>>>>;

/** Tracks which tab serves each model, its health, and repaired adapter selectors. */
class Providers {
  private tabFor = new Map<ProviderFamily, number>();
  private status = new Map<ProviderFamily, { status: ProviderStatus; detail?: string }>();
  private busy = new Set<ProviderFamily>();
  private overrides: Overrides = {};
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;

  async init() {
    this.overrides = (await chrome.storage.local.get(OVERRIDES_KEY))[OVERRIDES_KEY] ?? {};
    chrome.tabs.onRemoved.addListener(() => this.scheduleRefresh());
    chrome.tabs.onUpdated.addListener((_id, info) => {
      if (info.status === "complete" || info.url) this.scheduleRefresh();
    });
    contentLink.onConnect(() => this.scheduleRefresh(800));
    await this.refresh();
  }

  /** The adapter with any locally repaired selectors put first in each fallback chain. */
  adapter(f: ProviderFamily): AdapterConfig {
    const base = ADAPTERS[f];
    const o = this.overrides[f];
    if (!o) return base;
    const selectors = { ...base.selectors };
    for (const key of Object.keys(o) as (keyof AdapterSelectors)[]) {
      const css = o[key];
      if (css) selectors[key] = [{ css }, ...base.selectors[key]];
    }
    return { ...base, selectors, version: `${base.version}+repaired` };
  }

  async saveOverride(f: ProviderFamily, found: Partial<Record<keyof AdapterSelectors, string>>) {
    this.overrides[f] = { ...(this.overrides[f] ?? {}), ...found };
    await chrome.storage.local.set({ [OVERRIDES_KEY]: this.overrides });
  }

  getOverride(f: ProviderFamily) {
    return this.overrides[f] ? { ...this.overrides[f] } : undefined;
  }

  async setOverride(f: ProviderFamily, o: Partial<Record<keyof AdapterSelectors, string>> | undefined) {
    if (o) this.overrides[f] = o;
    else delete this.overrides[f];
    await chrome.storage.local.set({ [OVERRIDES_KEY]: this.overrides });
  }

  async resetOverride(f: ProviderFamily) {
    delete this.overrides[f];
    await chrome.storage.local.set({ [OVERRIDES_KEY]: this.overrides });
    await this.refresh();
  }

  tabOf(f: ProviderFamily) {
    return this.tabFor.get(f) ?? null;
  }

  setBusy(f: ProviderFamily, on: boolean) {
    on ? this.busy.add(f) : this.busy.delete(f);
    this.publish();
  }

  private repairingSince = new Map<ProviderFamily, number>();

  setStatus(f: ProviderFamily, status: ProviderStatus, detail?: string) {
    if (status === "repairing" && this.status.get(f)?.status !== "repairing") this.repairingSince.set(f, Date.now());
    this.status.set(f, { status, detail });
    this.publish();
  }

  scheduleRefresh(delay = 400) {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refresh(), delay);
  }

  /** Find a tab for each family (prefer the one already assigned, then the most recently used). */
  async refresh() {
    const tabs = await chrome.tabs.query({});
    const byFamily = new Map<ProviderFamily, chrome.tabs.Tab[]>();
    for (const t of tabs) {
      const f = familyForUrl(t.url);
      if (f && t.id != null) byFamily.set(f, [...(byFamily.get(f) ?? []), t]);
    }
    for (const f of FAMILIES) {
      const list = byFamily.get(f) ?? [];
      const current = this.tabFor.get(f);
      const keep = list.find((t) => t.id === current);
      const pick = keep ?? list.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
      if (pick?.id != null) this.tabFor.set(f, pick.id);
      else {
        this.tabFor.delete(f);
        this.status.delete(f);
      }
    }
    this.publish();
    // probe idle tabs in the background
    await Promise.all(FAMILIES.filter((f) => this.tabFor.has(f) && !this.busy.has(f)).map((f) => this.probe(f, 4000)));
  }

  async probe(f: ProviderFamily, waitMs = 4000): Promise<ProbeResult | null> {
    const tabId = this.tabFor.get(f);
    if (tabId == null) return null;
    const cur = this.status.get(f);
    if (cur?.status === "repairing" && Date.now() - (this.repairingSince.get(f) ?? 0) < 130_000) return null;
    await contentLink.ensureInjected(tabId);
    if (!contentLink.isConnected(tabId)) {
      this.setStatus(f, "loading", "Waiting for the page to load");
      return null;
    }
    try {
      const r = await contentLink.request<ProbeResult>(tabId, { cmd: "probe", adapter: this.adapter(f), waitMs }, waitMs + 3000);
      const detail =
        r.status === "needs_login" ? "Log in to this site in its tab" :
        r.status === "unhealthy" ? `Can't find: ${r.missing.join(", ")}. Click Repair` : undefined;
      this.setStatus(f, r.status, detail);
      return r;
    } catch (e) {
      this.setStatus(f, "loading", (e as Error).message);
      return null;
    }
  }

  /** Open the model's site if no tab exists, without stealing focus. */
  async open(f: ProviderFamily): Promise<number> {
    const existing = this.tabFor.get(f);
    if (existing != null) {
      try {
        await chrome.tabs.get(existing);
        return existing;
      } catch {
        this.tabFor.delete(f);
      }
    }
    const tab = await chrome.tabs.create({ url: ADAPTERS[f].homeUrl, active: false });
    this.tabFor.set(f, tab.id!);
    this.setStatus(f, "loading", "Opening…");
    return tab.id!;
  }

  async focus(f: ProviderFamily) {
    const tabId = this.tabFor.get(f);
    if (tabId == null) return this.open(f);
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab?.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
    return tabId;
  }

  list(): ProviderInfo[] {
    return FAMILIES.map((f) => {
      const tabId = this.tabFor.get(f) ?? null;
      const s = this.status.get(f);
      const status: ProviderStatus = tabId == null ? "closed" : this.busy.has(f) ? "busy" : s?.status ?? "loading";
      return {
        id: tabId == null ? f : `${f}@tab:${tabId}`,
        family: f,
        label: ADAPTERS[f].label,
        tabId,
        status,
        adapterVersion: this.adapter(f).version,
        adapterSource: this.overrides[f] ? "repaired" : "bundled",
        detail: tabId == null ? "No tab open. Click to open" : s?.detail,
      };
    });
  }

  publish() {
    store.setProviders(this.list());
  }
}

export const providers = new Providers();
