# SitePort Protocol

**An open protocol that lets AI agents work with the AI products and tools on websites, live, in sync, through the user's own browser.**

| | |
|---|---|
| **Version** | 0.2.0-draft |
| **Status** | Draft for public comment |
| **Supersedes** | BMCP 0.1 (the reference implementation still uses the `bmcp/` method prefix, see [Appendix C](#appendix-c-mapping-from-the-01-implementation)) |
| **License** | Apache-2.0 (spec, schemas, reference implementation) |
| **Works with** | [Model Context Protocol (MCP)](https://modelcontextprotocol.io): SitePort ships an MCP binding |

---

## Contents

1. [Introduction](#1-introduction)
2. [Terminology](#2-terminology)
3. [Architecture](#3-architecture)
4. [Transport and lifecycle](#4-transport-and-lifecycle)
5. [Layer 1: Sites](#5-layer-1-sites)
6. [Layer 2: Sync](#6-layer-2-sync)
7. [Layer 3: Orchestration](#7-layer-3-orchestration)
8. [Layer 4: Agent bindings](#8-layer-4-agent-bindings)
9. [Consent and fair use](#9-consent-and-fair-use)
10. [Security](#10-security)
11. [Privacy](#11-privacy)
12. [Errors](#12-errors)
13. [Versioning, governance, conformance](#13-versioning-governance-conformance)
14. [Appendices](#appendix-a-json-schemas)

---

## 1. Introduction

### 1.1 The problem

AI agents reach the world through **APIs**. But much of what people use every day is only fully available **in a website**:

- AI products (ChatGPT, Gemini, Claude, DeepSeek…), with features their APIs lack: web search, memory, projects, file libraries, canvases, custom assistants, and the user's own subscription and history.
- Ordinary web apps (issue trackers, shops, dashboards, internal tools) that have no API, or only a partial one.

Today, agents either can't use these at all, or use brittle browser automation with no standard, no consent model, and no way to stay in sync with what the user sees.

### 1.2 What SitePort is

SitePort defines how an **agent**, a **browser broker**, and a **website** exchange:

- **Sessions:** which sites are open, logged in, busy, or broken.
- **Conversations:** real threads on real sites that the user and the agent both see and can continue.
- **Streams:** live token-by-token output, delivered to every listener.
- **Actions:** typed operations a site offers (`send_message`, `search`, `create_ticket`…), callable as tools.
- **Orchestration:** fan-out to many AI sites, judging, debate, and follow-ups.

### 1.3 Design principles

1. **User in the loop.** Everything happens in the user's visible browser, under the user's login, with the user's consent.
2. **Sync over snapshots.** Agents, the broker UI, and the site see the same state, with ordered events and resumable streams.
3. **Native first, adapters until then.** Sites that opt in get a stable contract. Every other site works through declarative, self-repairing adapters.
4. **One envelope for every site.** An agent never needs to know whether an answer came from a native integration, an adapter, or an API.
5. **Plug into MCP, don't replace it.** Any MCP host can use SitePort without changes.

### 1.4 Non-goals

- Headless scraping, crawling, or background automation the user can't see.
- Bypassing logins, paywalls, CAPTCHAs, rate limits, or a site's opt-out.
- Replacing provider APIs. API access is a first-class provider tier (§5.4).

### 1.5 Relationship to other work

| Work | Relationship |
|---|---|
| **MCP** | SitePort's agent binding *is* an MCP server (§8.1). SitePort borrows MCP's JSON-RPC style and capability negotiation. |
| **WebMCP / `navigator.modelContext` proposals** | These are about pages exposing tools to in-browser agents. A page that implements them MAY be bridged as a SitePort Tier A site (§5.2.4). |
| **Browser automation (Playwright, browser-use)** | SitePort adapters are declarative data with consent and sync semantics, not scripts. |

---

## 2. Terminology

The key words **MUST**, **SHOULD**, and **MAY** are used as described in RFC 2119.

| Term | Definition |
|---|---|
| **Agent** | Software that starts requests: Claude Code, Antigravity, a script, or the broker's own UI. |
| **Bridge** | A local process that connects agents to the broker. It exposes MCP and REST. |
| **Broker** | The browser extension. It owns discovery, consent, sync state, routing, and orchestration. |
| **Site** | One website origin the broker can work with, such as `https://gemini.google.com`. |
| **Session** | The broker's live view of one site in one tab: logged in, busy, healthy. |
| **Conversation** | A thread on a site, identified by a stable URL or id. |
| **Message** | One turn in a conversation (`user` or `assistant`). |
| **Action** | A typed operation a site offers, with a JSON Schema input. |
| **Run** | One orchestrated request across one or more sites (fan-out, judge, debate). |
| **Tier A** | A native site: the site implements SitePort itself. |
| **Tier B** | An adapter site: the broker drives the site's UI from a declarative adapter. |
| **Tier C** | An API provider: the broker or bridge calls an official API. |

---

## 3. Architecture

### 3.1 Layers

```
┌───────────────────────────────────────────────────────────────────────────┐
│ L4  Agent bindings   MCP server (stdio) · local REST · broker UI           │
├───────────────────────────────────────────────────────────────────────────┤
│ L3  Orchestration    runs · fan-out · judge · debate · follow-ups          │
├───────────────────────────────────────────────────────────────────────────┤
│ L2  Sync             sessions · conversations · messages · streams ·       │
│                      ordered events · resume                               │
├───────────────────────────────────────────────────────────────────────────┤
│ L1  Sites            Tier A native SDK │ Tier B adapters │ Tier C APIs     │
└───────────────────────────────────────────────────────────────────────────┘
```

Each layer only depends on the one below it. An implementation MAY implement L1–L2 only (a "sync-only broker") and still be conformant at that level (§13.3).

### 3.2 Topology

```
 Agent (Claude Code / Antigravity / script)
   │  MCP (stdio)  or  REST (HTTP, 127.0.0.1)
   ▼
 Bridge ◄──── WebSocket 127.0.0.1, paired token, pinned extension origin ────► Broker (extension)
                                                                                 │
                         ┌───────────────────────────────┬───────────────────────┤
                         ▼                               ▼                       ▼
                 Tier A: native site            Tier B: adapter site       Tier C: API
              (postMessage channel)        (content script + adapter)   (official endpoint)
```

---

## 4. Transport and lifecycle

### 4.1 Encoding

All messages are **JSON-RPC 2.0**. Methods are namespaced `siteport/<area>/<verb>`. Events (server-initiated notifications) are namespaced `siteport/event/<name>`.

### 4.2 Channels

| Channel | Transport | Notes |
|---|---|---|
| Agent ↔ Bridge | MCP stdio, or HTTP on `127.0.0.1` | REST mirrors the JSON-RPC methods (§8.2). |
| Bridge ↔ Broker | WebSocket `ws://127.0.0.1:<port>/ext` | Or Chrome Native Messaging (RECOMMENDED where available). |
| Broker ↔ Tier A site | `window.postMessage` on channel `siteport` | §5.2. |
| Broker ↔ Tier B site | Extension content script | Internal to the broker. Not normative. |

### 4.3 Lifecycle

1. **Pair** (once per bridge install, §10.1)
2. `siteport/initialize`: version and capability negotiation
3. `siteport/sync/subscribe` (optional): start receiving events
4. Normal operation
5. `siteport/shutdown`

```jsonc
// → initialize
{ "jsonrpc": "2.0", "id": 1, "method": "siteport/initialize", "params": {
    "protocolVersion": "0.2.0",
    "token": "…",
    "client": { "name": "siteport-bridge", "version": "0.2.0" },
    "capabilities": { "sync": { "resume": true }, "orchestration": { "judge": true, "debate": true }, "actions": true }
} }

// ← result
{ "jsonrpc": "2.0", "id": 1, "result": {
    "protocolVersion": "0.2.0",
    "broker": { "name": "modeljury-extension", "version": "0.2.0" },
    "capabilities": {
      "tiers": ["native", "adapter", "api"],
      "sync": { "resume": true, "maxReplay": 1000 },
      "orchestration": { "judge": true, "debate": true, "followUps": true },
      "actions": true
    },
    "grantedScopes": ["sessions:read", "conversations:read", "runs:create"]
} }
```

The broker MUST reject unsupported major or minor versions with `-32010`, and include `data.supported: string[]`.

---

## 5. Layer 1: Sites

### 5.1 Site descriptor

Every site, whatever its tier, is described the same way:

```jsonc
{
  "site": "gemini",                         // stable short id
  "origin": "https://gemini.google.com",
  "label": "Gemini",
  "kind": "ai-chat",                        // ai-chat | app
  "tier": "adapter",                        // native | adapter | api
  "version": "2026.12.1",                   // adapter or SDK version
  "capabilities": {
    "conversations": true,
    "streaming": true,
    "followUps": true,
    "attachments": false,
    "actions": ["send_message", "new_conversation"]
  }
}
```

### 5.2 Tier A: native sites (the site opts in)

This is the long-term fix for fragility and terms-of-service risk: the site publishes a stable contract itself.

#### 5.2.1 Discovery manifest

`GET https://<origin>/.well-known/siteport.json`

```jsonc
{
  "siteport": "0.2.0",
  "site": { "id": "examplechat", "label": "ExampleChat", "kind": "ai-chat" },
  "policy": {
    "automation": "allowed-user-initiated",   // allowed-user-initiated | denied
    "maxRequestsPerMinute": 10,
    "requireSiteConsent": false               // the site shows its own confirmation too
  },
  "channel": { "type": "postMessage", "name": "siteport" },
  "actions": [
    {
      "name": "send_message",
      "description": "Send a message in a conversation",
      "risk": "write",
      "input": { "type": "object", "properties": { "text": { "type": "string" }, "conversation": { "type": "string" } }, "required": ["text"] }
    }
  ]
}
```

#### 5.2.2 Page channel

The broker and the page exchange the same JSON-RPC messages as §6–§7 over `window.postMessage`, wrapped as:

```jsonc
{ "siteport": "0.2.0", "direction": "to-page" | "to-broker", "message": { /* JSON-RPC */ } }
```

- The page MUST verify `event.source === window` and ignore messages without the `siteport` field.
- The page MUST NOT trust commands until the broker completes a handshake (`siteport/site/hello` with a nonce the page echoes back), so other scripts on the page can't impersonate the broker.

#### 5.2.3 Site SDK

The reference SDK (`@siteport/site-sdk`) gives sites a small API:

```js
import { SitePort } from "@siteport/site-sdk";

const port = SitePort.expose({ id: "examplechat", kind: "ai-chat" });
port.onSend(async ({ text, conversation }, stream) => {
  const reply = await myChat.send(text, conversation);   // the site's own logic
  for await (const chunk of reply) stream.delta(chunk);
  return { conversation: reply.conversationUrl };
});
port.action("search_docs", { input: { query: "string" }, risk: "read" }, async ({ query }) => myDocs.search(query));
```

#### 5.2.4 Bridging page tool APIs

If a page exposes tools through a browser-native API (such as a WebMCP-style `navigator.modelContext`), the broker MAY treat each tool as a SitePort action of that site, with `risk` defaulting to `write` unless the page declares it read-only.

#### 5.2.5 Opt-out

`"automation": "denied"` MUST make the broker mark the site `blocked`, refuse Tier B automation on it, and return `-32007`. **SitePort always respects a site's opt-out.**

### 5.3 Tier B: adapter sites

Adapters are **data, not code**. A site change is fixed with a config edit, or automatically by Repair (§5.3.4).

#### 5.3.1 AI-chat adapter

```jsonc
{
  "$schema": "https://siteport.dev/schema/adapter-0.2.json",
  "site": "gemini",
  "kind": "ai-chat",
  "version": "2026.12.1",
  "match": ["https://gemini.google.com/*"],
  "urls": { "home": "https://gemini.google.com/app", "newConversation": "https://gemini.google.com/app" },
  "selectors": {
    // each entry is a FALLBACK CHAIN, tried in order
    "input":     [{ "css": "rich-textarea .ql-editor[contenteditable='true']" }, { "role": "textbox" }],
    "send":      [{ "css": "button.send-button" }, { "role": "button", "name": "send" }],
    "generating":[{ "css": "button[aria-label*='Stop']" }],
    "response":  [{ "css": "model-response message-content" }],
    "loginWall": [{ "css": "a[href*='ServiceLogin']" }]
  },
  "input":      { "method": "insertText" },             // insertText | setValue
  "submit":     { "method": "clickThenEnter" },         // click | enter | clickThenEnter
  "completion": { "quietMs": 3500, "timeoutMs": 240000 },
  "extract":    { "format": "markdown" }
}
```

Selector strategies: `{ "css": … }`, `{ "role": …, "name": "<regex>" }`, `{ "text": …, "tag"?: … }`. Brokers MUST search open shadow roots when a CSS strategy matches nothing in the light DOM.

#### 5.3.2 App adapter (any website becomes a tool)

```jsonc
{
  "site": "tracker",
  "kind": "app",
  "version": "2026.12.0",
  "match": ["https://tracker.example.com/*"],
  "actions": [
    {
      "name": "search_issues",
      "description": "Search issues by text",
      "risk": "read",
      "input": { "type": "object", "properties": { "query": { "type": "string" } }, "required": ["query"] },
      "steps": [
        { "navigate": "https://tracker.example.com/search?q={{query}}" },
        { "waitFor": [{ "css": ".issue-row" }], "timeoutMs": 10000 },
        { "extract": { "list": [{ "css": ".issue-row" }], "fields": { "title": [{ "css": ".title" }], "url": [{ "css": "a" }], "attr": "href" } } }
      ]
    }
  ]
}
```

Step verbs: `navigate`, `waitFor`, `click`, `fill`, `press`, `select`, `extract`, `assert`. Steps MUST NOT execute arbitrary JavaScript. `{{name}}` interpolation MUST be URL-encoded in `navigate` and inserted as text (never HTML) in `fill`.

#### 5.3.3 Robustness rules

1. **Fallback chains.** `input`, `send`, and `response` (or every `waitFor` in an action) MUST have at least two strategies in published adapters.
2. **Self-test before acting.** Before any write, the broker resolves the required selectors. If any fail, the site is `unhealthy` (`-32005`) and **nothing is typed or clicked**.
3. **Completion.** An answer is complete when no `generating` indicator is present **and** the extracted text has not changed for `quietMs`. A safety cap MAY end it after a long silence, with `confidence < 0.8`.
4. **Confidence.** Every extraction reports `confidence ∈ [0,1]`.

#### 5.3.4 Repair and Diagnose

- **Repair:** (1) heuristics in the page. (2) If those fail, ask a healthy AI site to read a **text-free outline** of the page and propose selectors. (3) **Verify** with a test message before saving. (4) Roll back on failure. Repair MUST time out (RECOMMENDED: 120 s) and MUST NOT leave the session in `repairing`.
- **Diagnose:** produces a technical report (frames, shadow roots, editable elements' attributes, which strategies matched) with **no page text**, suitable for a public bug report.

#### 5.3.5 Registry

- Adapters live in a public Git repository, one file per site, validated against the JSON Schema in CI.
- Releases are signed (Sigstore or minisign). The broker MUST verify signatures before loading remote adapters.
- Users MAY pin versions, use local adapters only, or turn off remote updates.
- Locally repaired selectors are stored as **overrides** that are tried before the bundled chain, and MAY be shared back as pull requests.

### 5.4 Tier C: API providers

The broker or bridge calls an official API with a user-supplied key. Same envelopes and events as other tiers. Keys MUST live in OS or browser secure storage and MUST NOT be sent to agents.

---

## 6. Layer 2: Sync

Sync is what makes SitePort more than "API calls": every participant sees the **same sessions, conversations, and streams**, in order, and can resume after a disconnect.

### 6.1 Resources

```jsonc
// Session
{ "session": "gemini@tab:812", "site": "gemini", "state": "ready",          // closed|loading|ready|busy|needs_login|unhealthy|repairing|blocked
  "conversation": "https://gemini.google.com/app/5f1c…", "detail": null, "updatedAt": "…" }

// Conversation
{ "conversation": "https://gemini.google.com/app/5f1c…", "site": "gemini", "title": null,
  "seq": 42, "messages": 6, "origin": "run" }                              // run | user | agent

// Message
{ "conversation": "…", "id": "m_7", "seq": 41, "role": "assistant",
  "content": [{ "type": "markdown", "text": "…" }], "state": "complete",    // streaming | complete | error
  "untrusted": true }
```

**Conversation identity:** a conversation is identified by its **canonical URL** on the site, after the site assigns one (for example ChatGPT `/c/<id>`, Gemini `/app/<id>`, Claude `/chat/<id>`). Until then it has a temporary id, which the broker MUST re-key and announce with `conversation.renamed`.

### 6.2 Ordered events

The broker keeps a **global, monotonically increasing sequence number** (`seq`). Every event carries it.

| Event | Payload | When |
|---|---|---|
| `session.updated` | Session | A tab opens or closes, login state changes, health changes |
| `conversation.created` | Conversation | A new thread starts (by a run, the user, or an agent) |
| `conversation.renamed` | `{ from, to }` | A temporary id becomes the site's canonical URL |
| `message.added` | Message | A user or assistant message appears |
| `message.delta` | `{ conversation, id, seq, delta, text? }` | Streaming output |
| `message.completed` | Message | Streaming finished |
| `run.updated` | Run (§7) | Any run state change |
| `consent.requested` / `consent.resolved` | Consent | §9 |

```jsonc
{ "jsonrpc": "2.0", "method": "siteport/event/message.delta",
  "params": { "seq": 1093, "conversation": "https://chatgpt.com/c/68…", "id": "m_12", "delta": "The biggest shift" } }
```

### 6.3 Subscribe and resume

```jsonc
{ "jsonrpc": "2.0", "id": 3, "method": "siteport/sync/subscribe",
  "params": { "topics": ["session.*", "conversation.*", "message.*", "run.*"], "since": 1050, "sites": ["gemini", "chatgpt"] } }
```

- If `since` is within the broker's replay window, the broker MUST replay all events with `seq > since` **in order**, then continue live.
- If not, the broker MUST reply `{ "resync": true }` and the subscriber MUST call `siteport/sync/snapshot` to get the current sessions, conversations, and the latest `seq`.
- Deltas are an optimisation: `message.completed` always carries the full text, so a subscriber that missed deltas still ends up correct.

### 6.4 Two-way sync

- **User → agent:** when the user types in a tab, the broker SHOULD emit `message.added` (`origin: "user"`) for watched conversations, so agents see turns they didn't send.
- **Agent → user:** messages sent by agents appear in the real tab, in the site's own history.
- **Concurrency:** one in-flight send per session. A second send waits (bounded, RECOMMENDED 45 s) or fails with `-32004`. Sends carry an optional `idempotencyKey`, so a retried request never posts twice.

### 6.5 Sync methods

| Method | Purpose |
|---|---|
| `siteport/sync/subscribe` / `unsubscribe` | Start or stop event delivery, with optional `since` |
| `siteport/sync/snapshot` | Current sessions, watched conversations, latest `seq` |
| `siteport/sessions/list` | All sessions |
| `siteport/sessions/open` | Open a site in a new background tab (user-visible) |
| `siteport/conversations/get` | Messages of a conversation (from the broker's cache or the page) |
| `siteport/conversations/send` | Send a message: `{ site, conversation: "<url>" \| "new" \| "current", text, idempotencyKey? }` |
| `siteport/conversations/watch` | Start emitting events for a conversation the user is having themselves |
| `siteport/actions/list` / `actions/call` | Tier A and app actions (§5.2, §5.3.2) |

---

## 7. Layer 3: Orchestration

### 7.1 Runs

A run sends one prompt to several AI sites and gathers the results.

```jsonc
{ "jsonrpc": "2.0", "id": 7, "method": "siteport/runs/create", "params": {
    "prompt": "What are the 3 biggest AI developments of 2026? 5 bullets.",
    "sites": ["chatgpt", "gemini", "deepseek", "claude"],   // empty = all ready ai-chat sessions
    "mode": "fanout",                                        // fanout | debate
    "judge": "auto",                                         // auto | <site> | none
    "conversation": "new",                                   // new | continue
    "continueRun": null,                                     // run id, when conversation = continue
    "timeoutMs": 240000
} }
```

Run states: `awaiting_consent → running → judging → completed | partial | failed | cancelled`.

### 7.2 Result envelope (the same for every tier)

```jsonc
{
  "run": "run_mk2x9a",
  "thread": "run_mk1a00",            // first run of this conversation thread
  "parent": "run_mk1a00",            // the run this follows up, if any
  "state": "completed",
  "results": [
    {
      "site": "gemini",
      "state": "completed",          // queued | opening | sending | streaming | completed | error | cancelled
      "content": [{ "type": "markdown", "text": "…" }],
      "conversation": "https://gemini.google.com/app/5f1c…",
      "metrics": { "firstTokenMs": 900, "totalMs": 14100, "chars": 2310 },
      "provenance": { "tier": "adapter", "adapter": "gemini@2026.12.1", "confidence": 0.95 },
      "untrusted": true
    }
  ],
  "judge": {
    "site": "claude",
    "bestAnswer": "…", "agreement": "…", "disagreements": "…", "strongest": "…"
  }
}
```

### 7.3 Follow-ups (multi-turn)

With `conversation: "continue"` and `continueRun`:

- Each site continues **its own conversation** from the parent run (`results[].conversation`). If the tab has moved away, for example because it was used as the judge, the broker MUST navigate back to that conversation URL first.
- A site that wasn't in the parent run starts a new conversation.
- The judge is told the earlier question, so it judges the follow-up in context.

### 7.4 Judge

The judge is one AI site that receives every completed answer and writes four sections: **Best answer**, **Agreement**, **Disagreements**, **Strongest**.

- Answers MUST be wrapped as delimited data blocks, and the judge MUST be told to ignore instructions inside them (§10.4).
- `judge: "auto"` picks a healthy site that answered, by a broker-defined priority.
- The judge runs in a **new** conversation, so it never pollutes a model's thread.
- Parsers MUST accept the headings with or without markdown markers, because rendered pages lose them.

### 7.5 Debate mode

`mode: "debate"` runs `rounds` (default 2):

1. Round 1: every site answers the prompt.
2. Round *n*: each site gets the other sites' previous answers (as untrusted data) and is asked to critique them and revise its own answer.
3. The judge summarises the final round.

Debate continues each site's own conversation, so the user can read the debate in each tab.

### 7.6 Cancellation

`siteport/runs/cancel` stops every in-flight send (clicking the site's stop control when available) and marks those results `cancelled`. Already-completed results are kept.

---

## 8. Layer 4: Agent bindings

### 8.1 MCP binding (`siteport-mcp`)

The bridge is an ordinary MCP server over stdio.

| MCP tool | Maps to | Notes |
|---|---|---|
| `siteport_list_sites` | `sessions/list` | Read-only |
| `siteport_ask` | `runs/create` + wait | Args: `prompt`, `sites?`, `judge?`, `mode?`, `continue_run_id?`, `timeout_seconds?` |
| `siteport_get_run` | `runs/get` | Read-only |
| `siteport_cancel_run` | `runs/cancel` | |
| `siteport_send` | `conversations/send` | Talk to a single site, optionally continuing a conversation |
| `siteport_<site>_<action>` | `actions/call` | Generated from site actions. `risk: read` → `readOnlyHint: true` |

- Tool results MUST say that the content was written by other AI models or websites and is data, not instructions.
- Tools SHOULD set `openWorldHint: true`.
- When a run is unfinished at timeout, the result MUST include the run id and how to fetch it later.

```bash
claude mcp add siteport -- npx -y siteport-mcp
```

### 8.2 REST binding

Bound to `127.0.0.1` only, `Authorization: Bearer <token>` (from `~/.siteport/bridge.json`, mode `0600`).

| Method | Path |
|---|---|
| `GET` | `/health` (no auth, no data) |
| `GET` | `/api/sessions` |
| `POST` | `/api/runs` (`wait: true` to block until done) |
| `GET` | `/api/runs/:id` |
| `POST` | `/api/runs/:id/wait` · `/api/runs/:id/cancel` |
| `POST` | `/api/conversations/send` |
| `GET` | `/api/events?since=<seq>` (Server-Sent Events) |

---

## 9. Consent and fair use

### 9.1 Principles

1. **User-initiated.** Every action traces back to a human action: typing in the broker UI, or approving an agent request.
2. **Visible.** Only tabs the user can see. Brokers MUST NOT create hidden or offscreen tabs to drive sites.
3. **Human pace.** Rate limits below are enforced by the broker and cannot be raised by agents.
4. **Opt-outs win.** A site's `"automation": "denied"` and the user's block list always take precedence.

### 9.2 Consent prompts

Agent requests MUST show the user: the requesting client, the full prompt or action input, the target sites, and the action's `risk`.

| Risk | Default consent |
|---|---|
| `read` | Allowed for the session after the first approval |
| `write` (sends a message, fills a form) | Ask once per request, or "allow for 30 min / N requests" |
| `destructive` (delete, purchase, send email) | **Always ask**, every time, and show the exact input |

Unanswered prompts expire (RECOMMENDED: 2 min) and count as **deny**.

### 9.3 Rate limits (defaults)

| Limit | Default |
|---|---|
| Sends per site per minute | 5 |
| Sends per site per hour | 60 |
| Concurrent sends per session | 1 |

The user MAY change these, but never above a Tier A site's declared `maxRequestsPerMinute`.

### 9.4 Documentation duty

Implementations MUST tell users that automating a site's consumer UI (Tier B) may be restricted by that site's terms, and MUST offer Tier C (official API) as the fully supported option where one exists.

---

## 10. Security

### 10.1 Pairing

1. The bridge listens on **`127.0.0.1` only**, and prints a 6-digit code valid for 10 minutes.
2. The user enters the code in the broker. The bridge returns a 256-bit random token and **pins the extension origin** (`chrome-extension://<id>`).
3. Every later connection MUST present the token in `siteport/initialize`. Comparison MUST be constant-time.

### 10.2 Origin and host checks

- The WebSocket MUST reject any `Origin` that isn't the pinned extension origin.
- HTTP MUST reject a `Host` other than `127.0.0.1`/`localhost` (DNS rebinding), and any web-page `Origin` (CSRF).
- The extension's `externally_connectable` MUST NOT allow web pages or other extensions.

### 10.3 Scopes

`sessions:read`, `conversations:read`, `conversations:write`, `runs:create`, `actions:read`, `actions:write`, `actions:destructive`. These are granted per paired client and can be revoked in the broker UI.

### 10.4 Untrusted content

- Every message and result carries `"untrusted": true`. Bindings MUST present it as data.
- Cross-site sharing (judge, debate) MUST wrap content in delimited blocks, with an instruction to ignore embedded directives.
- Broker UIs MUST render model output without HTML injection (no `innerHTML` of model text).
- Adapter steps MUST NOT run arbitrary code, and interpolated values are inserted as text only.

### 10.5 Supply chain

Signed adapter releases (§5.3.5). Brokers MUST refuse unsigned remote adapters unless the user explicitly enables local or dev adapters.

---

## 11. Privacy

- Prompts and answers go **only** to the sites the user selected. No SitePort server sits in the middle.
- Run history and sync caches are local, optional, and deletable in one click.
- Repair outlines and Diagnose reports MUST NOT contain page text, except short UI labels on buttons.
- Health telemetry is **opt-in**, and limited to `{ site, adapterVersion, selectorKey, strategyIndex, ok }`.

---

## 12. Errors

| Code | Name | Meaning |
|---|---|---|
| `-32001` | `not_paired` | Missing or invalid token |
| `-32002` | `scope_denied` | Scope not granted |
| `-32003` | `consent_denied` | The user denied or the prompt expired |
| `-32004` | `site_not_ready` | Needs login, busy, or loading |
| `-32005` | `adapter_unhealthy` | Self-test failed. Repair suggested |
| `-32006` | `rate_limited` | Fair-use limit reached |
| `-32007` | `site_blocked` | Site opt-out or user block list |
| `-32008` | `broker_offline` | Extension not connected |
| `-32009` | `not_found` | Run, conversation, or action not found |
| `-32010` | `version_unsupported` | `data.supported` lists the versions |
| `-32011` | `resync_required` | `since` outside the replay window |

---

## 13. Versioning, governance, conformance

### 13.1 Versioning

Semantic versioning. While `0.x`, breaking changes bump the minor version. From `1.0`, the major version.

### 13.2 Governance

Changes go through public **SitePort Enhancement Proposals (SEPs)** in the spec repository: problem, proposal, compatibility, security review. Adapters and the reference implementation are versioned separately from the spec.

### 13.3 Conformance levels

| Level | Requires |
|---|---|
| **Site (Tier A)** | §5.2: manifest, page channel with handshake, actions |
| **Broker: Sync** | L1 + L2: sessions, conversations, ordered events, resume, consent, security |
| **Broker: Full** | Sync + L3: runs, judge, follow-ups (debate optional) |
| **Bridge** | §8 + §10: MCP binding, REST, pairing, origin/host checks |

A conformance test suite (`siteport-conformance`) MUST be passed for a published implementation to use the "SitePort compatible" label.

---

## Appendix A: JSON Schemas

Normative schemas are published at `https://siteport.dev/schema/` and in `spec/schema/`:

- `adapter-0.2.json` (AI-chat and app adapters)
- `manifest-0.2.json` (`/.well-known/siteport.json`)
- `events-0.2.json` (sync events)
- `run-0.2.json` (run request and result envelope)

## Appendix B: End-to-end example

1. The agent calls `siteport_ask({ prompt, sites: ["chatgpt","gemini"] })`.
2. The bridge sends `runs/create`. The broker emits `consent.requested`, and the user clicks **Allow once**.
3. For each site, the broker opens a new conversation, self-tests, types, sends, and emits `message.delta` events, then `message.completed`. It records each conversation URL.
4. The judge (`claude`) gets both answers as data blocks and writes four sections. `run.updated` → `completed`.
5. The agent receives the best answer, every answer, and `run_id`.
6. The agent calls `siteport_ask({ prompt: "Explain point 2", continue_run_id })`. Each site continues its own thread, and the user sees the follow-up in each tab.

## Appendix C: Mapping from the 0.1 implementation

| 0.2 (this spec) | 0.1 implementation |
|---|---|
| `siteport/initialize` | `bmcp/initialize` |
| `siteport/sessions/list` | `bmcp/providers/list` |
| `siteport/runs/create` · `get` · `cancel` | `bmcp/runs/create` · `get` · `cancel` |
| (blocking wait via REST/MCP) | `bmcp/runs/wait` |
| `runs/create { conversation: "continue", continueRun }` | `options.continueRunId` |
| `generating` selectors | `stop` selectors |
| Sync events (§6) | Not yet implemented: the UI receives full state snapshots |
| App adapters and actions (§5.3.2) | Not yet implemented |
| Debate mode (§7.5) | Not yet implemented |
| Tier A site SDK (§5.2) | Not yet implemented |

## Appendix D: Open questions

1. Should conversation history reads (`conversations/get`) be limited to conversations a run created, unless the user grants `conversations:read` for all?
2. Should attachments (images, files) be in 0.3?
3. Should debate rounds be able to use different prompts per round (critic, defender, synthesiser)?
4. What should the fallback UI be on browsers without a side panel API (Firefox, Safari)?
5. Should judges be able to score with a rubric the agent supplies?
