import {
  BmcpError,
  ErrorCodes,
  buildJudgePrompt,
  parseJudgeReply,
  type ConsentDecision,
  type ConsentRequest,
  type ProviderFamily,
  type ProviderResult,
  type Run,
  type RunRequest,
} from "@bmcp/protocol";
import { ADAPTERS, FAMILIES } from "../adapters";
import { contentLink } from "./contentLink";
import { providers } from "./providers";
import { store } from "./store";

const FINAL = new Set(["completed", "partial", "failed", "cancelled"]);
const JUDGE_PRIORITY: ProviderFamily[] = ["claude", "chatgpt", "gemini", "deepseek"];

// ───────────── Fair-use rate limit (per site, enforced locally) ─────────────

const LIMITS = { perMinute: 5, perHour: 60 };
const history = new Map<ProviderFamily, number[]>();
function takeToken(f: ProviderFamily) {
  const now = Date.now();
  const list = (history.get(f) ?? []).filter((t) => now - t < 3600_000);
  if (list.filter((t) => now - t < 60_000).length >= LIMITS.perMinute || list.length >= LIMITS.perHour) {
    throw new BmcpError(ErrorCodes.rateLimited, `${ADAPTERS[f].label}: fair-use limit reached, wait a minute`);
  }
  list.push(now);
  history.set(f, list);
}

// ───────────── One job at a time per site ─────────────

const locks = new Map<ProviderFamily, Promise<unknown>>();
/** Run jobs one at a time per site, but never wait forever behind a stuck job. */
function withLock<T>(f: ProviderFamily, fn: () => Promise<T>, waitMs = 45_000): Promise<T> {
  const prev = locks.get(f) ?? Promise.resolve();
  const gate = new Promise<void>((resolve, reject) => {
    const t = setTimeout(
      () => reject(new BmcpError(ErrorCodes.providerNotReady, `${ADAPTERS[f].label} is still busy with an earlier question. Press Stop on it, or refresh its tab`)),
      waitMs,
    );
    prev.catch(() => undefined).then(() => {
      clearTimeout(t);
      resolve();
    });
  });
  const next = gate.then(fn);
  // If we gave up waiting, later jobs keep waiting on the earlier one; otherwise they wait on us.
  locks.set(f, gate.then(() => next, () => prev).catch(() => undefined));
  return next;
}

// ───────────── Job events from content scripts ─────────────

interface JobHooks {
  onProgress?: (text: string) => void;
  onPhase?: (phase: "sending" | "streaming") => void;
  lastActivity: number;
}
const jobs = new Map<string, JobHooks>();
contentLink.onEvent((_tab, e) => {
  const j = jobs.get(e.jobId);
  if (!j) return;
  j.lastActivity = Date.now();
  if (e.event === "progress") j.onProgress?.(e.text);
  else j.onPhase?.(e.phase);
});

/** Briefly bring a stalled background tab to the front: some sites pause streaming while hidden. */
async function nudge(tabId: number) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.active) return;
    const [prev] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    await chrome.tabs.update(tabId, { active: true });
    setTimeout(() => prev?.id != null && chrome.tabs.update(prev.id, { active: true }).catch(() => undefined), 1500);
  } catch {
    /* tab gone */
  }
}

export interface AskOptions {
  newChat: boolean;
  conversationUrl?: string; // continue this exact conversation
  onProgress?: (text: string) => void;
  onPhase?: (phase: "opening" | "sending" | "streaming") => void;
  cancelSignal?: { cancelled: boolean; jobId?: string; tabId?: number };
}

/**
 * Drive one site: open/refresh the tab, verify the adapter, type, send, wait, extract.
 * Used for answers, the judge, and Repair verification.
 */
export function askOnProvider(f: ProviderFamily, prompt: string, opts: AskOptions): Promise<{ text: string; confidence: number; url?: string }> {
  return withLock(f, async () => {
    takeToken(f);
    providers.setBusy(f, true);
    const jobId = crypto.randomUUID();
    const hooks: JobHooks = { onProgress: opts.onProgress, onPhase: opts.onPhase, lastActivity: Date.now() };
    let nudgeTimer: ReturnType<typeof setInterval> | null = null;
    try {
      opts.onPhase?.("opening");
      const existed = providers.tabOf(f) != null;
      const since = Date.now();
      const tabId = await providers.open(f);
      if (opts.cancelSignal) {
        opts.cancelSignal.jobId = jobId;
        opts.cancelSignal.tabId = tabId;
      }
      if (opts.conversationUrl) {
        // follow-up: go back to the earlier conversation if the tab moved away (e.g. it was used as judge)
        if (!existed) await contentLink.waitForHello(tabId, since - 1);
        const tab = await chrome.tabs.get(tabId);
        if (tab.url !== opts.conversationUrl) {
          const navAt = Date.now();
          await chrome.tabs.update(tabId, { url: opts.conversationUrl });
          await contentLink.waitForHello(tabId, navAt);
        } else await contentLink.ensureInjected(tabId);
      } else if (!existed) {
        await contentLink.waitForHello(tabId, since - 1);
      } else if (opts.newChat) {
        const tab = await chrome.tabs.get(tabId);
        const url = ADAPTERS[f].newChatUrl;
        const navAt = Date.now();
        if (tab.url === url) await chrome.tabs.reload(tabId);
        else await chrome.tabs.update(tabId, { url });
        await contentLink.waitForHello(tabId, navAt);
      } else {
        await contentLink.ensureInjected(tabId);
      }
      if (opts.cancelSignal?.cancelled) throw new Error("Cancelled");

      const probe = await providers.probe(f, 15000);
      if (!probe) throw new BmcpError(ErrorCodes.providerNotReady, "Tab is not ready");
      if (probe.status === "needs_login") throw new BmcpError(ErrorCodes.providerNotReady, "Not logged in: log in in the tab");
      if (probe.status === "unhealthy")
        throw new BmcpError(ErrorCodes.adapterUnhealthy, `Site layout changed (missing ${probe.missing.join(", ")}). Click Repair`);

      jobs.set(jobId, hooks);
      if (store.state.settings.autoNudge) {
        let lastNudge = 0;
        nudgeTimer = setInterval(() => {
          const now = Date.now();
          if (now - hooks.lastActivity > 10_000 && now - lastNudge > 20_000) {
            lastNudge = now;
            nudge(tabId);
          }
        }, 4000);
      }
      const adapter = providers.adapter(f);
      const out = await contentLink.request<{ text: string; confidence: number }>(
        tabId,
        { cmd: "ask", jobId, prompt, adapter },
        adapter.completion.timeoutMs + 30_000,
      );
      const url = (await chrome.tabs.get(tabId).catch(() => null))?.url;
      return { ...out, url };
    } finally {
      if (nudgeTimer) clearInterval(nudgeTimer);
      jobs.delete(jobId);
      providers.setBusy(f, false);
      providers.scheduleRefresh(1500);
    }
  });
}

// ───────────── Runs ─────────────

class Runs {
  private waiters = new Map<string, Set<(r: Run) => void>>();
  private cancels = new Map<string, Map<ProviderFamily, { cancelled: boolean; jobId?: string; tabId?: number }>>();
  private consentResolvers = new Map<string, (d: ConsentDecision) => void>();
  private sessionAllow = new Map<string, { until: number; left: number }>();

  async create(req: RunRequest): Promise<Run> {
    const prompt = req.prompt.trim();
    if (!prompt) throw new BmcpError(-32602, "Prompt is empty");
    const parent = req.options?.continueRunId ? store.getRun(req.options.continueRunId) : undefined;
    if (req.options?.continueRunId && !parent) throw new BmcpError(ErrorCodes.runNotFound, "The chat to continue was not found");
    const fams = (req.providers.length ? req.providers : parent ? parent.providers : providers.list().filter((p) => p.tabId != null).map((p) => p.family))
      .filter((f, i, a) => FAMILIES.includes(f) && a.indexOf(f) === i);
    if (!fams.length) throw new BmcpError(ErrorCodes.providerNotReady, "No model tabs are open. Open ChatGPT, Gemini, DeepSeek or Claude first");

    const id = `run_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const run: Run = {
      id,
      threadId: parent?.threadId ?? id,
      parentRunId: parent?.id,
      createdAt: Date.now(),
      prompt,
      providers: fams,
      options: {
        newChat: parent ? false : req.options?.newChat ?? true,
        judge: req.options?.judge ?? "auto",
        timeoutMs: req.options?.timeoutMs ?? 240_000,
      },
      origin: req.origin,
      state: req.origin.kind === "agent" ? "awaiting_consent" : "running",
      results: Object.fromEntries(
        fams.map((f) => [f, { provider: f, label: ADAPTERS[f].label, state: "queued", text: "", metrics: { chars: 0 }, confidence: 0, untrusted: true } satisfies ProviderResult]),
      ),
    };
    store.addRun(run);
    void this.execute(run);
    return run;
  }

  private async execute(run: Run) {
    if (run.origin.kind === "agent") {
      const ok = await this.requestConsent(run, run.origin.client);
      if (!ok) {
        run.state = "cancelled";
        for (const r of Object.values(run.results)) {
          r.state = "cancelled";
          r.error = "Denied by user";
        }
        return this.finish(run);
      }
      run.state = "running";
      store.touchRun();
    }

    const signals = new Map<ProviderFamily, { cancelled: boolean; jobId?: string; tabId?: number }>();
    this.cancels.set(run.id, signals);

    await Promise.all(
      run.providers.map(async (f) => {
        const res = run.results[f];
        const signal = { cancelled: false } as { cancelled: boolean; jobId?: string; tabId?: number };
        signals.set(f, signal);
        const t0 = Date.now();
        res.metrics.startedAt = t0;
        try {
          const parent = run.parentRunId ? store.getRun(run.parentRunId) : undefined;
          const conversationUrl = parent?.results[f]?.conversationUrl;
          const out = await askOnProvider(f, run.prompt, {
            // a model added mid-thread starts fresh; the others continue their conversation
            newChat: parent ? !conversationUrl : run.options.newChat,
            conversationUrl,
            cancelSignal: signal,
            onPhase: (p) => {
              res.state = p;
              store.touchRun();
            },
            onProgress: (text) => {
              if (signal.cancelled) return;
              if (!res.metrics.firstTokenMs && text) res.metrics.firstTokenMs = Date.now() - t0;
              res.state = "streaming";
              res.text = text;
              res.metrics.chars = text.length;
              store.touchRun();
            },
          });
          if (signal.cancelled) throw new Error("Cancelled");
          res.text = out.text;
          res.confidence = out.confidence;
          res.conversationUrl = out.url;
          res.metrics.chars = out.text.length;
          res.state = "completed";
        } catch (e) {
          res.state = signal.cancelled ? "cancelled" : "error";
          res.error = (e as Error).message;
        }
        res.metrics.totalMs = Date.now() - t0;
        store.touchRun();
      }),
    );

    if (run.state === "cancelled") return this.finish(run);
    await this.judge(run);
    const done = Object.values(run.results).filter((r) => r.state === "completed").length;
    run.state = done === run.providers.length ? "completed" : done > 0 ? "partial" : "failed";
    this.finish(run);
  }

  /** Ask one model to compare all answers and write the best combined answer. */
  async judge(run: Run, forced?: ProviderFamily | "auto") {
    const choice = forced ?? run.options.judge;
    const answers = Object.values(run.results).filter((r) => r.state === "completed" && r.text);
    if (choice === "none" || answers.length < 2) return;
    const usable = (f: ProviderFamily) => providers.tabOf(f) != null && answers.some((a) => a.provider === f);
    const judgeF: ProviderFamily | undefined =
      choice !== "auto" ? choice : JUDGE_PRIORITY.find(usable) ?? answers[0].provider;
    if (!judgeF) return;

    run.state = "judging";
    run.judge = { provider: judgeF, state: "running", raw: "" };
    store.touchRun();
    try {
      const previous = run.parentRunId ? store.getRun(run.parentRunId)?.prompt : undefined;
      const prompt = buildJudgePrompt(run.prompt, answers.map((a) => ({ label: a.label, text: a.text })), previous);
      const out = await askOnProvider(judgeF, prompt, {
        newChat: true,
        onProgress: (t) => {
          run.judge!.raw = t;
          Object.assign(run.judge!, parseJudgeReply(t));
          store.touchRun();
        },
      });
      run.judge = { provider: judgeF, state: "completed", raw: out.text, ...parseJudgeReply(out.text) };
    } catch (e) {
      run.judge = { ...run.judge!, state: "error", error: (e as Error).message };
    }
    store.touchRun();
  }

  async rejudge(runId: string, judge: ProviderFamily | "auto") {
    const run = store.getRun(runId);
    if (!run) throw new BmcpError(ErrorCodes.runNotFound, "Run not found");
    const prev = run.state;
    await this.judge(run, judge);
    run.state = prev === "judging" ? "completed" : prev;
    store.touchRun();
  }

  private finish(run: Run) {
    this.cancels.delete(run.id);
    store.touchRun();
    this.waiters.get(run.id)?.forEach((w) => w(run));
    this.waiters.delete(run.id);
  }

  cancel(runId: string) {
    const run = store.getRun(runId);
    if (!run || FINAL.has(run.state)) return;
    const pending = [...this.consentResolvers.keys()].find((k) => store.state.consents.find((c) => c.id === k)?.runId === runId);
    if (pending) this.decideConsent(pending, "deny");
    run.state = "cancelled";
    for (const [, s] of this.cancels.get(runId) ?? []) {
      s.cancelled = true;
      if (s.jobId && s.tabId != null) contentLink.request(s.tabId, { cmd: "cancel", jobId: s.jobId }, 3000).catch(() => undefined);
    }
    store.touchRun();
  }

  /** Resolve when the run reaches a final state (or after timeoutMs with the current snapshot). */
  wait(runId: string, timeoutMs: number): Promise<Run> {
    const run = store.getRun(runId);
    if (!run) return Promise.reject(new BmcpError(ErrorCodes.runNotFound, "Run not found"));
    if (FINAL.has(run.state)) return Promise.resolve(run);
    return new Promise((resolve) => {
      const set = this.waiters.get(runId) ?? new Set();
      const done = (r: Run) => {
        clearTimeout(timer);
        resolve(r);
      };
      const timer = setTimeout(() => {
        set.delete(done);
        resolve(store.getRun(runId)!);
      }, timeoutMs);
      set.add(done);
      this.waiters.set(runId, set);
    });
  }

  // ───────────── Consent for agent-initiated runs ─────────────

  private requestConsent(run: Run, client: string): Promise<boolean> {
    const allow = this.sessionAllow.get(client);
    if (allow && allow.until > Date.now() && allow.left > 0) {
      allow.left--;
      return Promise.resolve(true);
    }
    const c: ConsentRequest = {
      id: crypto.randomUUID(),
      runId: run.id,
      client,
      prompt: run.prompt,
      providers: run.providers,
      createdAt: Date.now(),
      expiresAt: Date.now() + 120_000,
    };
    store.setConsents([...store.state.consents, c]);
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.decideConsent(c.id, "deny"), 120_000);
      this.consentResolvers.set(c.id, (d) => {
        clearTimeout(timer);
        if (d === "allow_session") this.sessionAllow.set(client, { until: Date.now() + 30 * 60_000, left: 20 });
        resolve(d !== "deny");
      });
    });
  }

  decideConsent(consentId: string, decision: ConsentDecision) {
    const r = this.consentResolvers.get(consentId);
    this.consentResolvers.delete(consentId);
    store.setConsents(store.state.consents.filter((c) => c.id !== consentId));
    r?.(decision);
  }
}

export const runs = new Runs();
