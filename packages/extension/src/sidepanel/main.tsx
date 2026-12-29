import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ProviderFamily, ProviderInfo, Run } from "@bmcp/protocol";
import { PORT_SIDEPANEL, type BgToPanel, type PanelCommand, type UiState } from "../shared/messages";
import "./styles.css";

// ───────────── Connection to the background ─────────────

function useBmcp() {
  const [state, setState] = useState<UiState | null>(null);
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const pending = useRef(new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>());
  const nextId = useRef(1);

  useEffect(() => {
    let alive = true;
    const connect = () => {
      const port = chrome.runtime.connect({ name: PORT_SIDEPANEL });
      portRef.current = port;
      port.onMessage.addListener((m: BgToPanel) => {
        if (m.type === "state") setState(m.state);
        else {
          const p = pending.current.get(m.reqId);
          pending.current.delete(m.reqId);
          m.ok ? p?.resolve(m.result) : p?.reject(new Error(m.error));
        }
      });
      port.onDisconnect.addListener(() => alive && setTimeout(connect, 500));
    };
    connect();
    return () => {
      alive = false;
      portRef.current?.disconnect();
    };
  }, []);

  const send = useCallback(<T,>(command: PanelCommand) => {
    const reqId = nextId.current++;
    return new Promise<T>((resolve, reject) => {
      pending.current.set(reqId, { resolve: resolve as (v: unknown) => void, reject });
      portRef.current?.postMessage({ type: "cmd", reqId, command });
    });
  }, []);

  return { state, send };
}

// ───────────── Small pieces ─────────────

const BRAND: Record<ProviderFamily, { color: string; mono: string }> = {
  chatgpt: { color: "#10a37f", mono: "G" },
  gemini: { color: "#7c8cf8", mono: "Ge" },
  deepseek: { color: "#4d6bfe", mono: "D" },
  claude: { color: "#d97757", mono: "C" },
};

const STATUS_TEXT: Record<ProviderInfo["status"], string> = {
  closed: "Not open",
  loading: "Loading…",
  ready: "Ready",
  busy: "Working…",
  needs_login: "Log in needed",
  unhealthy: "Needs repair",
  repairing: "Repairing…",
};

function Mono({ f, size = 30 }: { f: ProviderFamily; size?: number }) {
  return (
    <span className="mono" style={{ background: BRAND[f].color, width: size, height: size, fontSize: size * 0.4 }}>
      {BRAND[f].mono}
    </span>
  );
}

const Icon = {
  send: <svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12 2-12 2z" /></svg>,
  copy: <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M16 1H4a2 2 0 0 0-2 2v14h2V3h12zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2m0 16H8V7h11z" /></svg>,
  eye: <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M12 5c-7 0-10 7-10 7s3 7 10 7 10-7 10-7-3-7-10-7m0 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8" /></svg>,
  stop: <svg viewBox="0 0 24 24" width="14" height="14"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /></svg>,
  spark: <svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 2l2.4 6.6L21 11l-6.6 2.4L12 20l-2.4-6.6L3 11l6.6-2.4z" /></svg>,
};

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="icon-btn" title="Copy" onClick={() => { navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1200); }}>
      {done ? "✓" : Icon.copy}
    </button>
  );
}

// ───────────── Safe markdown (no innerHTML: model output is untrusted) ─────────────

function inline(s: string, key = 0): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\(https?:[^)\s]+\))/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const t = m[0];
    const k = `${key}-${i++}`;
    if (t.startsWith("`")) out.push(<code key={k}>{t.slice(1, -1)}</code>);
    else if (t.startsWith("**")) out.push(<strong key={k}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith("[")) {
      const [, label, href] = t.match(/\[([^\]]+)\]\(([^)]+)\)/)!;
      out.push(<a key={k} href={href} target="_blank" rel="noreferrer noopener">{label}</a>);
    } else out.push(<em key={k}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => {
    const lines = text.split("\n");
    const nodes: ReactNode[] = [];
    let i = 0, k = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (line.startsWith("```")) {
        const body: string[] = [];
        i++;
        while (i < lines.length && !lines[i].startsWith("```")) body.push(lines[i++]);
        i++;
        nodes.push(<pre key={k++}><code>{body.join("\n")}</code></pre>);
      } else if (/^#{1,6}\s/.test(line)) {
        nodes.push(<h4 key={k++}>{inline(line.replace(/^#+\s/, ""), k)}</h4>);
        i++;
      } else if (/^\s*([-*]|\d+\.)\s/.test(line)) {
        const items: string[] = [];
        const ordered = /^\s*\d+\./.test(line);
        while (i < lines.length && /^\s*([-*]|\d+\.)\s/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*]|\d+\.)\s/, ""));
        const L = ordered ? "ol" : "ul";
        nodes.push(<L key={k++}>{items.map((it, j) => <li key={j}>{inline(it, j)}</li>)}</L>);
      } else if (line.startsWith(">")) {
        nodes.push(<blockquote key={k++}>{inline(line.replace(/^>\s?/, ""), k)}</blockquote>);
        i++;
      } else if (line.trim() === "") i++;
      else {
        const para: string[] = [];
        while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*([-*]|\d+\.)\s|>)/.test(lines[i])) para.push(lines[i++]);
        nodes.push(<p key={k++}>{inline(para.join(" "), k)}</p>);
      }
    }
    return nodes;
  }, [text]);
  return <div className="md">{blocks}</div>;
}

// ───────────── Models ─────────────

function ModelGrid({ state, selected, toggle, send, toast }: {
  state: UiState; selected: ProviderFamily[]; toggle: (f: ProviderFamily) => void;
  send: ReturnType<typeof useBmcp>["send"]; toast: (s: string) => void;
}) {
  return (
    <div className="models">
      {state.providers.map((p) => {
        const on = selected.includes(p.family);
        return (
          <div key={p.family} className={`model ${on ? "on" : ""} st-${p.status}`} onClick={() => toggle(p.family)} title={p.detail}>
            <Mono f={p.family} />
            <div className="model-txt">
              <b>{p.label}</b>
              <span><i className="dot" />{STATUS_TEXT[p.status]}</span>
            </div>
            <div className="model-act" onClick={(e) => e.stopPropagation()}>
              {p.status === "closed" ? (
                <button className="chip" onClick={() => send({ cmd: "openProvider", family: p.family })}>Open</button>
              ) : p.status === "unhealthy" ? (
                <button className="chip warn" onClick={async () => {
                  toast(`Repairing ${p.label}…`);
                  const r = await send<{ ok: boolean; message: string }>({ cmd: "repair", family: p.family }).catch((e) => ({ ok: false, message: e.message }));
                  toast(`${p.label}: ${r.message}`);
                }}>Repair</button>
              ) : (
                <button className="icon-btn" title="Show tab" onClick={() => send({ cmd: "focusProvider", family: p.family })}>{Icon.eye}</button>
              )}
            </div>
            <span className={`check ${on ? "on" : ""}`}>{on ? "✓" : ""}</span>
          </div>
        );
      })}
    </div>
  );
}

// ───────────── Run view ─────────────

function BestAnswer({ run, send }: { run: Run; send: ReturnType<typeof useBmcp>["send"] }) {
  const [tab, setTab] = useState<"best" | "agree" | "differ" | "strong">("best");
  const j = run.judge;
  if (!j) return null;
  const body = { best: j.bestAnswer, agree: j.agreement, differ: j.disagreements, strong: j.strongest }[tab];
  return (
    <section className="best">
      <header>
        <span className="best-title">{Icon.spark} Best answer</span>
        <span className="muted">judged by <Mono f={j.provider} size={16} /> {j.provider}</span>
      </header>
      <nav className="seg">
        {(["best", "agree", "differ", "strong"] as const).map((t) => (
          <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
            {{ best: "Answer", agree: "Agree", differ: "Differ", strong: "Strongest" }[t]}
          </button>
        ))}
      </nav>
      {j.state === "error" ? (
        <div className="err">Judge failed: {j.error} <button className="chip" onClick={() => send({ cmd: "rejudge", runId: run.id, judge: "auto" })}>Retry</button></div>
      ) : body ? (
        <div className="best-body"><Markdown text={body} />{j.state === "completed" && <Copy text={body} />}</div>
      ) : (
        <div className="shimmer"><i /><i /><i /></div>
      )}
    </section>
  );
}

function AnswerCard({ r, onFocus }: { r: Run["results"][string]; onFocus: () => void }) {
  const [open, setOpen] = useState(false);
  const done = r.state === "completed";
  return (
    <article className={`answer s-${r.state}`}>
      <header>
        <Mono f={r.provider} size={22} />
        <b>{r.label}</b>
        <span className={`badge b-${r.state}`}>{r.state}</span>
        <span className="muted grow">{r.metrics.totalMs ? `${(r.metrics.totalMs / 1000).toFixed(1)}s` : ""}{done && r.confidence < 0.8 ? " · low confidence" : ""}</span>
        <button className="icon-btn" title="Show tab" onClick={onFocus}>{Icon.eye}</button>
        {r.text && <Copy text={r.text} />}
      </header>
      {r.error ? <div className="err">{r.error}</div> : r.text ? (
        <div className={`answer-body ${open ? "open" : ""}`}>
          <Markdown text={r.text} />
          {!open && r.text.length > 600 && <button className="more" onClick={() => setOpen(true)}>Show more</button>}
        </div>
      ) : <div className="shimmer"><i /><i /></div>}
    </article>
  );
}

function EarlierTurn({ run }: { run: Run }) {
  const [open, setOpen] = useState(false);
  const best = run.judge?.bestAnswer ?? Object.values(run.results).find((r) => r.text)?.text ?? "";
  return (
    <div className="turn" onClick={() => setOpen(!open)}>
      <div className="turn-q">{open ? "▾" : "▸"} {run.prompt}</div>
      {open && best && <div className="turn-a" onClick={(e) => e.stopPropagation()}><Markdown text={best} /></div>}
    </div>
  );
}

function RunView({ run, thread, send }: { run: Run; thread: Run[]; send: ReturnType<typeof useBmcp>["send"] }) {
  const live = ["running", "judging", "awaiting_consent"].includes(run.state);
  const earlier = thread.filter((r) => r.createdAt < run.createdAt);
  return (
    <div className="run">
      {earlier.length > 0 && (
        <div className="thread">
          <div className="muted">Conversation · {earlier.length + 1} turns</div>
          {earlier.map((r) => <EarlierTurn key={r.id} run={r} />)}
        </div>
      )}
      <div className="q">
        <p>{run.prompt}</p>
        <div className="q-meta">
          <span className={`badge b-${run.state}`}>{run.state.replace("_", " ")}</span>
          {run.origin.kind === "agent" && <span className="muted">from {run.origin.client}</span>}
          {live && <button className="chip" onClick={() => send({ cmd: "cancelRun", runId: run.id })}>{Icon.stop} Stop</button>}
        </div>
      </div>
      <BestAnswer run={run} send={send} />
      {Object.values(run.results).map((r) => (
        <AnswerCard key={r.provider} r={r} onFocus={() => send({ cmd: "focusProvider", family: r.provider })} />
      ))}
    </div>
  );
}

// ───────────── Views ─────────────

function AskView({ state, send, toast, viewRun, setViewRun }: {
  state: UiState; send: ReturnType<typeof useBmcp>["send"]; toast: (s: string) => void;
  viewRun: string | null; setViewRun: (id: string | null) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [selected, setSelected] = useState<ProviderFamily[]>(state.settings.selected);
  const [judge, setJudge] = useState(state.settings.defaultJudge);
  const [busy, setBusy] = useState(false);
  const run = state.runs.find((r) => r.id === viewRun) ?? state.runs[0];
  const thread = run ? state.runs.filter((r) => r.threadId === run.threadId).sort((a, b) => a.createdAt - b.createdAt) : [];
  const latest = thread[thread.length - 1];
  const canContinue = !!latest && ["completed", "partial"].includes(latest.state) && Object.values(latest.results).some((r) => r.conversationUrl);
  const [mode, setMode] = useState<"new" | "continue">("new");
  const continuing = mode === "continue" && canContinue;

  const toggle = (f: ProviderFamily) => setSelected((s) => (s.includes(f) ? s.filter((x) => x !== f) : [...s, f]));
  const ask = async () => {
    if (!prompt.trim() || !selected.length) return;
    setBusy(true);
    try {
      const id = await send<string>({
        cmd: "ask",
        prompt,
        providers: selected,
        judge,
        newChat: state.settings.newChat,
        continueRunId: continuing ? latest.id : undefined,
      });
      setMode("continue");
      setViewRun(id);
      setPrompt("");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {state.consents.map((c) => (
        <div key={c.id} className="consent">
          <b>{c.client}</b> wants to ask {c.providers.join(", ")}:
          <blockquote>{c.prompt.slice(0, 300)}</blockquote>
          <div className="row">
            <button className="btn" onClick={() => send({ cmd: "consent", consentId: c.id, decision: "allow_once" })}>Allow once</button>
            <button className="btn ghost" onClick={() => send({ cmd: "consent", consentId: c.id, decision: "allow_session" })}>Allow 30 min</button>
            <button className="btn ghost danger" onClick={() => send({ cmd: "consent", consentId: c.id, decision: "deny" })}>Deny</button>
          </div>
        </div>
      ))}
      <ModelGrid state={state} selected={selected} toggle={toggle} send={send} toast={toast} />
      <div className={`composer ${continuing ? "follow" : ""}`}>
        {canContinue && (
          <nav className="seg mode">
            <button className={!continuing ? "on" : ""} onClick={() => setMode("new")}>＋ New chat</button>
            <button className={continuing ? "on" : ""} onClick={() => setMode("continue")}>↩ Continue this chat</button>
          </nav>
        )}
        {continuing && <div className="muted follow-hint">Follow-up to: “{latest.prompt.slice(0, 70)}{latest.prompt.length > 70 ? "…" : ""}”</div>}
        <textarea
          placeholder={continuing ? "Ask a follow-up…" : "Ask every model at once…"}
          value={prompt}
          rows={3}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) ask(); }}
        />
        <div className="composer-bar">
          <label className="muted">Judge
            <select value={judge} onChange={(e) => setJudge(e.target.value as typeof judge)}>
              <option value="auto">Auto</option>
              {state.providers.map((p) => <option key={p.family} value={p.family}>{p.label}</option>)}
              <option value="none">None</option>
            </select>
          </label>
          <button className="btn primary" disabled={busy || !prompt.trim() || !selected.length} onClick={ask}>
            {Icon.send} {continuing ? "Follow up" : "Ask"} {selected.length} {selected.length === 1 ? "model" : "models"}
          </button>
        </div>
      </div>
      {run ? <RunView run={latest ?? run} thread={thread} send={send} /> : (
        <div className="empty">
          <h3>Ask once. Compare everything.</h3>
          <p>Log in to the AI sites in their tabs, pick models above, and ask. BMCP sends your question to each one, collects the answers, and writes the best combined answer.</p>
        </div>
      )}
    </>
  );
}

function HistoryView({ state, send, open }: { state: UiState; send: ReturnType<typeof useBmcp>["send"]; open: (id: string) => void }) {
  if (!state.runs.length) return <div className="empty"><p>No questions yet.</p></div>;
  return (
    <div className="history">
      <div className="row end"><button className="chip" onClick={() => send({ cmd: "clearHistory" })}>Clear all</button></div>
      {state.runs.map((r) => (
        <div key={r.id} className="hist" onClick={() => open(r.id)}>
          <p>{r.parentRunId ? "↳ " : ""}{r.prompt}</p>
          <div className="q-meta">
            {r.providers.map((f) => <Mono key={f} f={f} size={16} />)}
            <span className={`badge b-${r.state}`}>{r.state}</span>
            <span className="muted grow">{new Date(r.createdAt).toLocaleString()}</span>
            <button className="icon-btn" onClick={(e) => { e.stopPropagation(); send({ cmd: "deleteRun", runId: r.id }); }}>✕</button>
          </div>
        </div>
      ))}
    </div>
  );
}

function SettingsView({ state, send, toast }: { state: UiState; send: ReturnType<typeof useBmcp>["send"]; toast: (s: string) => void }) {
  const [code, setCode] = useState("");
  const [port, setPort] = useState(state.settings.bridgePort);
  const s = state.settings;
  return (
    <div className="settings">
      <section className="card">
        <h4>Agent bridge (MCP)</h4>
        <p className="muted">Lets Claude Code, Antigravity and other MCP agents use BMCP. Run <code>npx @bmcp/bridge serve</code>, then enter the code it prints.</p>
        <div className="row"><span className={`pill p-${state.bridge.status}`}>{state.bridge.status}</span><span className="muted">{state.bridge.detail}</span></div>
        {s.bridgeToken ? (
          <button className="btn ghost danger" onClick={() => send({ cmd: "unpair" })}>Unpair</button>
        ) : (
          <div className="row">
            <input placeholder="6-digit code" value={code} maxLength={6} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
            <input type="number" value={port} onChange={(e) => setPort(+e.target.value)} style={{ width: 80 }} />
            <button className="btn primary" disabled={code.length !== 6} onClick={() => send({ cmd: "pair", code, port }).then(() => toast("Paired ✓"), (e) => toast(e.message))}>Pair</button>
          </div>
        )}
        <label className="toggle"><input type="checkbox" checked={s.bridgeEnabled} onChange={(e) => send({ cmd: "updateSettings", patch: { bridgeEnabled: e.target.checked } })} /> Enable bridge</label>
      </section>
      <section className="card">
        <h4>Behaviour</h4>
        <label className="toggle"><input type="checkbox" checked={s.newChat} onChange={(e) => send({ cmd: "updateSettings", patch: { newChat: e.target.checked } })} /> Start a new chat for every question</label>
        <label className="toggle"><input type="checkbox" checked={s.autoNudge} onChange={(e) => send({ cmd: "updateSettings", patch: { autoNudge: e.target.checked } })} /> Briefly show a stalled background tab to wake it up</label>
        <p className="muted">Fair use: at most 5 questions per site per minute. BMCP only acts in tabs you opened, and only when you ask.</p>
      </section>
      <section className="card">
        <h4>Site adapters</h4>
        {state.providers.map((p) => (
          <div key={p.family} className="row adapter">
            <Mono f={p.family} size={20} /><b>{p.label}</b>
            <span className="muted grow">{p.adapterVersion}</span>
            <button className="chip" onClick={() => send<unknown>({ cmd: "diagnose", family: p.family }).then(
              (d) => navigator.clipboard.writeText("```json\n" + JSON.stringify(d, null, 1) + "\n```").then(() => toast(`${p.label} diagnostics copied. Paste them to the developer`)),
              (e) => toast(e.message),
            )}>Diagnose</button>
            <button className="chip" onClick={() => send<{ message: string }>({ cmd: "repair", family: p.family }).then((r) => toast(r.message), (e) => toast(e.message))}>Repair</button>
            {p.adapterSource === "repaired" && <button className="chip" onClick={() => send({ cmd: "resetAdapter", family: p.family })}>Reset</button>}
          </div>
        ))}
      </section>
    </div>
  );
}

// ───────────── App ─────────────

function App() {
  const { state, send } = useBmcp();
  const [view, setView] = useState<"ask" | "history" | "settings">("ask");
  const [viewRun, setViewRun] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toast = useCallback((m: string) => {
    setToastMsg(m);
    setTimeout(() => setToastMsg((cur) => (cur === m ? null : cur)), 3500);
  }, []);

  if (!state) return <div className="boot"><div className="logo" /></div>;
  return (
    <div className="app">
      <header className="top">
        <div className="brand"><div className="logo" /><div><b>BMCP</b><small>Ask once · compare all</small></div></div>
        <span className={`pill p-${state.bridge.status}`} title={state.bridge.detail} onClick={() => setView("settings")}>
          agent {state.bridge.status === "connected" ? "on" : "off"}
        </span>
      </header>
      <nav className="tabs">
        {(["ask", "history", "settings"] as const).map((v) => (
          <button key={v} className={view === v ? "on" : ""} onClick={() => setView(v)}>
            {v[0].toUpperCase() + v.slice(1)}{v === "ask" && state.consents.length ? <i className="badge-dot" /> : null}
          </button>
        ))}
      </nav>
      <main>
        {view === "ask" && <AskView state={state} send={send} toast={toast} viewRun={viewRun} setViewRun={setViewRun} />}
        {view === "history" && <HistoryView state={state} send={send} open={(id) => { setViewRun(id); setView("ask"); }} />}
        {view === "settings" && <SettingsView state={state} send={send} toast={toast} />}
      </main>
      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
