import { PORT_SIDEPANEL, type BgToPanel, type PanelCommand, type PanelToBg } from "../shared/messages";
import { bridge } from "./bridge";
import { contentLink } from "./contentLink";
import { providers } from "./providers";
import { repair } from "./repair";
import { runs } from "./runs";
import { store } from "./store";

// Clicking the toolbar icon opens the side panel.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);

contentLink.init();

const booted = (async () => {
  await store.ready;
  await providers.init();
  bridge.init();
})();

// ───────────── Side panel connection ─────────────

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_SIDEPANEL) return;
  const send = (m: BgToPanel) => {
    try {
      port.postMessage(m);
    } catch {
      /* closed */
    }
  };
  const unsubscribe = store.subscribe((state) => send({ type: "state", state }));
  port.onDisconnect.addListener(() => unsubscribe());
  port.onMessage.addListener(async (msg: PanelToBg) => {
    if (msg.type !== "cmd") return;
    await booted;
    try {
      const result = await handle(msg.command);
      send({ type: "res", reqId: msg.reqId, ok: true, result });
    } catch (e) {
      send({ type: "res", reqId: msg.reqId, ok: false, error: (e as Error).message });
    }
  });
  void providers.refresh();
});

async function handle(c: PanelCommand): Promise<unknown> {
  switch (c.cmd) {
    case "openProvider":
      await providers.open(c.family);
      return;
    case "focusProvider":
      await providers.focus(c.family);
      return;
    case "refreshProviders":
      await providers.refresh();
      return;
    case "ask": {
      await store.updateSettings({ selected: c.providers, defaultJudge: c.judge, newChat: c.newChat });
      const run = await runs.create({
        prompt: c.prompt,
        providers: c.providers,
        options: { judge: c.judge, newChat: c.newChat, continueRunId: c.continueRunId },
        origin: { kind: "sidepanel" },
      });
      return run.id;
    }
    case "cancelRun":
      runs.cancel(c.runId);
      return;
    case "deleteRun":
      store.deleteRun(c.runId);
      return;
    case "clearHistory":
      store.clearHistory();
      return;
    case "rejudge":
      void runs.rejudge(c.runId, c.judge);
      return;
    case "consent":
      runs.decideConsent(c.consentId, c.decision);
      return;
    case "repair":
      return repair(c.family);
    case "diagnose": {
      const tabId = providers.tabOf(c.family);
      if (tabId == null) throw new Error("Open this site's tab first");
      await contentLink.ensureInjected(tabId);
      return contentLink.request(tabId, { cmd: "diagnose", adapter: providers.adapter(c.family) }, 15000);
    }
    case "resetAdapter":
      await providers.resetOverride(c.family);
      return;
    case "pair":
      await bridge.pair(c.code, c.port);
      return;
    case "unpair":
      await bridge.unpair();
      return;
    case "updateSettings": {
      const before = store.state.settings;
      await store.updateSettings(c.patch);
      if (before.bridgeEnabled !== store.state.settings.bridgeEnabled || before.bridgePort !== store.state.settings.bridgePort) {
        bridge.reconnect();
      }
      return;
    }
  }
}
