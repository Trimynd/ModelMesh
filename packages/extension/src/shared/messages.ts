import type {
  AdapterConfig,
  AdapterSelectors,
  ConsentDecision,
  ConsentRequest,
  ProviderFamily,
  ProviderInfo,
  Run,
} from "@bmcp/protocol";

// ───────────── Settings & UI state (background → side panel) ─────────────

export interface Settings {
  bridgeEnabled: boolean;
  bridgePort: number;
  bridgeToken: string | null;
  autoNudge: boolean; // briefly focus a stalled background tab
  defaultJudge: ProviderFamily | "auto" | "none";
  newChat: boolean;
  selected: ProviderFamily[];
}

export const DEFAULT_SETTINGS: Settings = {
  bridgeEnabled: true,
  bridgePort: 7878,
  bridgeToken: null,
  autoNudge: true,
  defaultJudge: "auto",
  newChat: true,
  selected: ["chatgpt", "gemini", "deepseek", "claude"],
};

export type BridgeStatus = "disabled" | "unpaired" | "connecting" | "connected" | "offline";

export interface UiState {
  providers: ProviderInfo[];
  runs: Run[]; // newest first
  consents: ConsentRequest[];
  bridge: { status: BridgeStatus; detail?: string; client?: string };
  settings: Settings;
}

// ───────────── Side panel → background commands ─────────────

export type PanelCommand =
  | { cmd: "openProvider"; family: ProviderFamily }
  | { cmd: "focusProvider"; family: ProviderFamily }
  | { cmd: "refreshProviders" }
  | { cmd: "ask"; prompt: string; providers: ProviderFamily[]; judge: ProviderFamily | "auto" | "none"; newChat: boolean; continueRunId?: string }
  | { cmd: "cancelRun"; runId: string }
  | { cmd: "deleteRun"; runId: string }
  | { cmd: "clearHistory" }
  | { cmd: "rejudge"; runId: string; judge: ProviderFamily | "auto" }
  | { cmd: "consent"; consentId: string; decision: ConsentDecision }
  | { cmd: "repair"; family: ProviderFamily }
  | { cmd: "resetAdapter"; family: ProviderFamily }
  | { cmd: "diagnose"; family: ProviderFamily }
  | { cmd: "pair"; code: string; port: number }
  | { cmd: "unpair" }
  | { cmd: "updateSettings"; patch: Partial<Settings> };

export type PanelToBg = { type: "cmd"; reqId: number; command: PanelCommand };
export type BgToPanel =
  | { type: "state"; state: UiState }
  | { type: "res"; reqId: number; ok: true; result?: unknown }
  | { type: "res"; reqId: number; ok: false; error: string };

// ───────────── Background ↔ content script (per-tab port) ─────────────

export type ContentCommand =
  | { cmd: "probe"; adapter: AdapterConfig; waitMs: number }
  | { cmd: "ask"; jobId: string; prompt: string; adapter: AdapterConfig }
  | { cmd: "cancel"; jobId: string }
  | { cmd: "heuristicRepair"; adapter: AdapterConfig }
  | { cmd: "snapshot" }
  | { cmd: "diagnose"; adapter: AdapterConfig };

export interface ProbeResult {
  status: "ready" | "busy" | "needs_login" | "unhealthy";
  missing: (keyof AdapterSelectors)[];
}

export interface HeuristicRepairResult {
  found: Partial<Record<keyof AdapterSelectors, string>>;
}

export type BgToContent = { kind: "req"; reqId: number; command: ContentCommand };

export type ContentToBg =
  | { kind: "hello"; url: string }
  | { kind: "res"; reqId: number; ok: true; result?: unknown }
  | { kind: "res"; reqId: number; ok: false; error: string }
  | { kind: "event"; event: "progress"; jobId: string; text: string }
  | { kind: "event"; event: "phase"; jobId: string; phase: "sending" | "streaming" };

export const PORT_SIDEPANEL = "bmcp-sidepanel";
export const PORT_CONTENT = "bmcp-content";
