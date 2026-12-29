/**
 * BMCP content script: runs inside each AI chat tab (ChatGPT, Gemini, DeepSeek, Claude).
 * It is driven entirely by the adapter config the background sends, so a site change
 * means a config change, not a code change.
 */
import type { AdapterConfig } from "@bmcp/protocol";
import {
  PORT_CONTENT,
  type BgToContent,
  type ContentCommand,
  type ContentToBg,
  type HeuristicRepairResult,
  type ProbeResult,
} from "../shared/messages";
import {
  clickElement,
  deepQueryAll,
  shadowRoots,
  groupSelector,
  insertText,
  isEnabled,
  isVisible,
  pressEnter,
  resolveAll,
  resolveFirst,
  sleep,
  toMarkdown,
  uniqueSelector,
  waitFor,
} from "./dom";

declare global {
  interface Window {
    __bmcpLoaded?: boolean;
  }
}

if (!window.__bmcpLoaded) {
  window.__bmcpLoaded = true;
  start();
}

function start() {
  let port: chrome.runtime.Port | null = null;
  const cancelled = new Set<string>();

  const post = (msg: ContentToBg) => {
    try {
      port?.postMessage(msg);
    } catch {
      /* port closed */
    }
  };

  const connect = () => {
    try {
      port = chrome.runtime.connect({ name: PORT_CONTENT });
    } catch {
      return; // extension was reloaded; this script is orphaned
    }
    port.onMessage.addListener(async (msg: BgToContent) => {
      if (msg.kind !== "req") return;
      try {
        const result = await handle(msg.command);
        post({ kind: "res", reqId: msg.reqId, ok: true, result });
      } catch (e) {
        post({ kind: "res", reqId: msg.reqId, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    });
    port.onDisconnect.addListener(() => {
      port = null;
      // the service worker restarted: reconnect shortly
      setTimeout(connect, 1000);
    });
    post({ kind: "hello", url: location.href });
  };
  connect();

  async function handle(c: ContentCommand): Promise<unknown> {
    switch (c.cmd) {
      case "probe":
        return probe(c.adapter, c.waitMs);
      case "ask":
        return ask(c.jobId, c.prompt, c.adapter);
      case "cancel": {
        cancelled.add(c.jobId);
        return true;
      }
      case "heuristicRepair":
        return heuristicRepair(c.adapter);
      case "snapshot":
        return snapshot();
      case "diagnose":
        return diagnose(c.adapter);
    }
  }

  // ───────────── probe: is this tab usable right now? ─────────────

  async function probe(a: AdapterConfig, waitMs: number): Promise<ProbeResult> {
    const s = a.selectors;
    const input = await waitFor(() => resolveFirst(s.input), waitMs);
    if (!input) {
      const login = resolveFirst(s.loginWall);
      return { status: login ? "needs_login" : "unhealthy", missing: login ? [] : ["input"] };
    }
    const busy = !!resolveFirst(s.stop);
    return { status: busy ? "busy" : "ready", missing: [] };
  }

  // ───────────── ask: type, send, wait, extract ─────────────

  async function ask(jobId: string, prompt: string, a: AdapterConfig): Promise<{ text: string; confidence: number }> {
    const s = a.selectors;
    const input = await waitFor(() => resolveFirst(s.input), 15000);
    if (!input) throw new Error(resolveFirst(s.loginWall) ? "Not logged in" : "Input box not found: adapter needs repair");

    const baseline = responses(a);
    const baseCount = baseline.length;
    const baseLast = baseline.length ? toMarkdown(baseline[baseline.length - 1]) : "";

    post({ kind: "event", event: "phase", jobId, phase: "sending" });
    // Apps often re-create the editor right after load: re-find it and retry.
    let typed = false;
    for (let attempt = 0; attempt < 4 && !typed; attempt++) {
      if (attempt) await sleep(800);
      const el = resolveFirst(s.input) ?? input;
      typed = await insertText(el, prompt, a.input.method);
    }
    if (!typed) throw new Error("Could not type into the input box. Click the tab once, then try again");
    await sleep(400);

    const submitted = () =>
      !!resolveFirst(s.stop) ||
      responses(a).length > baseCount ||
      (resolveFirst(s.input)?.textContent ?? (resolveFirst(s.input) as HTMLTextAreaElement | null)?.value ?? "").trim() === "";

    const trySend = async (method: "click" | "enter") => {
      if (method === "click") {
        const btn = await waitFor(() => {
          const b = resolveFirst(s.send);
          return b && isEnabled(b) ? b : null;
        }, 4000);
        if (!btn) return false;
        clickElement(btn);
      } else {
        pressEnter(resolveFirst(s.input) ?? input);
      }
      return !!(await waitFor(submitted, 2500));
    };

    let sent = false;
    if (a.submit.method === "click") sent = await trySend("click");
    else if (a.submit.method === "enter") sent = (await trySend("enter")) || (await trySend("click"));
    else sent = (await trySend("click")) || (await trySend("enter"));
    if (!sent) throw new Error("Could not submit the message (send button not found or disabled)");

    post({ kind: "event", event: "phase", jobId, phase: "streaming" });
    return watchAnswer(jobId, a, baseCount, baseLast);
  }

  /** Last resort when no adapter selector matches: the last answer-looking block on the page. */
  function fallbackResponses(input: Element | null): Element[] {
    const re = /markdown|prose|message|response|answer|assistant/i;
    return Array.from(document.querySelectorAll("main div, main article, main section, div, article"))
      .filter((el) => {
        if (!re.test(`${el.className} ${el.getAttribute("data-testid") ?? ""} ${el.getAttribute("data-turn") ?? ""}`)) return false;
        if (el.closest("nav, aside, header, footer, form") || (input && el.contains(input))) return false;
        if (el.querySelector("textarea, [contenteditable='true']")) return false;
        const t = (el as HTMLElement).innerText?.trim() ?? "";
        return t.length > 1 && !Array.from(el.children).some((c) => re.test(String((c as HTMLElement).className)) && ((c as HTMLElement).innerText?.trim().length ?? 0) >= t.length * 0.9);
      });
  }

  function responses(a: AdapterConfig): Element[] {
    const found = resolveAll(a.selectors.response, false);
    return found.length ? found : fallbackResponses(resolveFirst(a.selectors.input));
  }

  function watchAnswer(jobId: string, a: AdapterConfig, baseCount: number, baseLast: string) {
    const s = a.selectors;
    return new Promise<{ text: string; confidence: number }>((resolve, reject) => {
      const startedAt = Date.now();
      let lastText = "";
      let lastChange = Date.now();
      let sawStop = false;
      let lastPost = 0;
      let finished = false;

      const finish = (fn: () => void) => {
        if (finished) return;
        finished = true;
        observer.disconnect();
        clearInterval(timer);
        fn();
      };

      const check = () => {
        if (cancelled.has(jobId)) {
          clickElement(resolveFirst(s.stop) ?? document.body);
          return finish(() => reject(new Error("Cancelled")));
        }
        const all = responses(a);
        const last = all[all.length - 1];
        const isNew = all.length > baseCount || (last && toMarkdown(last) !== baseLast);
        const text = isNew && last ? toMarkdown(last) : "";
        const streaming = !!resolveFirst(s.stop) || !!document.querySelector("[data-is-streaming='true']");
        if (streaming) sawStop = true;

        if (text !== lastText) {
          lastText = text;
          lastChange = Date.now();
          if (Date.now() - lastPost > 400) {
            lastPost = Date.now();
            post({ kind: "event", event: "progress", jobId, text });
          }
        }

        const still = Date.now() - lastChange;
        const quiet = still >= a.completion.quietMs;
        const longQuiet = still >= 45_000; // safety net if a "generating" indicator never goes away
        if (text && ((!streaming && quiet) || longQuiet)) {
          post({ kind: "event", event: "progress", jobId, text });
          return finish(() => resolve({ text, confidence: streaming ? 0.7 : sawStop ? 0.95 : 0.8 }));
        }
        if (!text && Date.now() - startedAt > 60_000) {
          return finish(() => reject(new Error("Sent, but couldn't read the answer. Click Repair on this model while its answer is visible")));
        }
        if (Date.now() - startedAt > a.completion.timeoutMs) {
          return finish(() =>
            text ? resolve({ text, confidence: 0.5 }) : reject(new Error("Timed out waiting for an answer")),
          );
        }
      };

      const observer = new MutationObserver(() => check());
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      // Timers are throttled in background tabs; the observer covers fast changes, this covers silence.
      const timer = setInterval(check, 500);
      check();
    });
  }

  // ───────────── Repair, step 1: heuristics (free, instant, no AI) ─────────────

  function heuristicRepair(a: AdapterConfig): HeuristicRepairResult {
    const found: HeuristicRepairResult["found"] = {};
    const area = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width * r.height;
    };

    // input: the biggest visible editable box, preferring the lower half of the page
    const editables = Array.from(document.querySelectorAll("textarea, [contenteditable='true'], [role='textbox']"))
      .filter(isVisible)
      .sort((x, y) => {
        const low = (el: Element) => (el.getBoundingClientRect().top > innerHeight / 3 ? 1 : 0);
        return low(y) - low(x) || area(y) - area(x);
      });
    const input = resolveFirst(a.selectors.input) ?? editables[0] ?? deepQueryAll("textarea, [contenteditable='true'], [role='textbox']").find(isVisible);
    if (input) found.input = uniqueSelector(input);

    // send: a button labelled send/submit, or the right-most icon button near the input
    const buttons = Array.from(document.querySelectorAll("button, [role='button']")).filter(isVisible);
    const label = (b: Element) => `${b.getAttribute("aria-label") ?? ""} ${b.getAttribute("data-testid") ?? ""} ${b.getAttribute("title") ?? ""}`;
    let send = buttons.find((b) => /send|submit/i.test(label(b))) ?? null;
    if (!send && input) {
      let scope: Element | null = input;
      for (let i = 0; i < 6 && scope && !send; i++) {
        scope = scope.parentElement;
        const near = Array.from(scope?.querySelectorAll("button, [role='button']") ?? []).filter((b) => isVisible(b) && b.querySelector("svg"));
        send = near.sort((x, y) => y.getBoundingClientRect().right - x.getBoundingClientRect().right)[0] ?? null;
      }
    }
    if (send) found.send = uniqueSelector(send);

    const stop = buttons.find((b) => /stop/i.test(label(b)));
    if (stop) found.stop = uniqueSelector(stop);

    // response: existing assistant-looking blocks (works best if the tab already has a conversation)
    const candidates = Array.from(
      document.querySelectorAll("[data-message-author-role='assistant'], [class*='markdown'], [class*='response'], message-content"),
    ).filter((el) => (el as HTMLElement).innerText?.length > 20);
    const resp = candidates[candidates.length - 1];
    if (resp) {
      const g = groupSelector(resp);
      if (g) found.response = g;
    }
    return { found };
  }

  // ───────────── Diagnose: technical facts about the page for bug reports (no page text) ─────────────

  function diagnose(a: AdapterConfig) {
    const describe = (el: Element) => {
      const attrs: Record<string, string> = { tag: el.tagName.toLowerCase() };
      if (el.id) attrs.id = el.id;
      const cls = Array.from(el.classList).slice(0, 6).join(" ");
      if (cls) attrs.class = cls;
      for (const n of ["role", "aria-label", "data-testid", "placeholder", "contenteditable", "data-placeholder", "type", "name"]) {
        const v = el.getAttribute(n);
        if (v) attrs[n] = v.slice(0, 60);
      }
      attrs.visible = String(isVisible(el));
      attrs.inShadow = String(el.getRootNode() instanceof ShadowRoot);
      attrs.parent = el.parentElement ? `${el.parentElement.tagName.toLowerCase()}.${Array.from(el.parentElement.classList).slice(0, 3).join(".")}` : "";
      return attrs;
    };
    const editSel = "textarea, [contenteditable='true'], [contenteditable=''], [role='textbox'], input[type='text']";
    const selectors: Record<string, { matchedStrategy: number; count: number }> = {};
    for (const [key, chain] of Object.entries(a.selectors)) {
      let matched = -1, count = 0;
      chain.forEach((s: unknown, i: number) => {
        if (matched >= 0) return;
        const n = resolveAll([s as never], false).length;
        if (n) { matched = i; count = n; }
      });
      selectors[key] = { matchedStrategy: matched, count };
    }
    return {
      adapter: `${a.id}@${a.version}`,
      page: location.origin + location.pathname,
      readyState: document.readyState,
      frames: Array.from(document.querySelectorAll("iframe")).map((f) => ({ src: (f.getAttribute("src") ?? "").slice(0, 100), size: `${f.clientWidth}x${f.clientHeight}` })),
      shadowRoots: shadowRoots().length,
      editables: deepQueryAll(editSel).slice(0, 8).map(describe),
      buttonsNearInput: (() => {
        const input = deepQueryAll(editSel).find(isVisible);
        let scope: Element | null = input ?? null;
        for (let i = 0; i < 5 && scope?.parentElement; i++) scope = scope.parentElement;
        return Array.from(scope?.querySelectorAll("button, [role='button']") ?? []).slice(0, 12).map(describe);
      })(),
      selectors,
      lastResponseCandidates: fallbackResponses(null).slice(-3).map(describe),
    };
  }

  // ───────────── Repair, step 2: a privacy-safe page outline for an AI to read ─────────────

  function snapshot(): string {
    const lines: string[] = [];
    const els = document.querySelectorAll(
      "button, [role='button'], textarea, input, [contenteditable='true'], [role='textbox'], a[href], [class*='markdown'], [class*='message'], [class*='response'], [data-testid], [data-message-author-role]",
    );
    for (const el of Array.from(els).slice(0, 300)) {
      if (!isVisible(el)) continue;
      const attrs: string[] = [];
      if (el.id) attrs.push(`id="${el.id}"`);
      const cls = Array.from(el.classList).slice(0, 4).join(" ");
      if (cls) attrs.push(`class="${cls}"`);
      for (const a of ["role", "aria-label", "data-testid", "placeholder", "contenteditable", "type", "data-message-author-role"]) {
        const v = el.getAttribute(a);
        if (v) attrs.push(`${a}="${v.slice(0, 40)}"`);
      }
      // Privacy: never include page text, except short button labels.
      const tag = el.tagName.toLowerCase();
      const btnText = tag === "button" ? ((el as HTMLElement).innerText ?? "").trim().slice(0, 20) : "";
      lines.push(`<${tag} ${attrs.join(" ")}>${btnText}`);
    }
    return lines.join("\n");
  }
}

