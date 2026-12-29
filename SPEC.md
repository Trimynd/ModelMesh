# Browser Model Context Protocol (BMCP)

**Version:** 0.1.0-draft
**Status:** Draft, open for comment
**License:** Apache-2.0 (spec and reference implementation)

---

## 1. Purpose

BMCP is an open protocol that lets an **AI agent** (Claude Code, Antigravity, any MCP host) and a **human** in the browser send one prompt to several **AI models running in browser tabs or through APIs**, collect the answers in a common format, and compare them.

BMCP solves four problems that ad-hoc "multi-chat" extensions leave open:

| Problem | How BMCP addresses it |
|---|---|
| **Fragile scraping:** site HTML changes and integrations break | A tiered provider model (§4) that prefers site-published integrations, and otherwise uses declarative, versioned, self-checking adapters with fallback selectors |
| **Terms-of-service risk:** automating consumer UIs | A consent model (§7) where everything is user-initiated, runs in visible tabs the user opened, is rate-limited, and always offers an official-API alternative |
| **Security:** local bridges that any website could drive | Authenticated pairing, origin pinning, per-tool scopes, and treating model output as untrusted data (§8) |
| **No interoperability:** every tool invents its own format | A JSON-RPC 2.0 wire format with capability negotiation, the same envelope for every provider, and an MCP binding (§9) |

### 1.1 Non-goals

- BMCP is **not** a headless scraping framework. It never drives hidden or background-created tabs without explicit user action.
- BMCP does **not** bypass logins, paywalls, CAPTCHAs, or rate limits of any provider.
- BMCP does **not** replace MCP. It **plugs into** MCP as a server, so existing agents can use it.

### 1.2 Relationship to other work

- **MCP (Model Context Protocol):** BMCP borrows MCP's JSON-RPC style, lifecycle, and capability negotiation, and ships an MCP server binding.
- **WebMCP / `navigator.modelContext` proposals:** these are about websites exposing tools to agents. BMCP's *Native provider* tier (§4.1) is designed to be compatible: a site that implements WebMCP-style tools can be a BMCP provider without a custom adapter.

---

## 2. Terminology

The key words MUST, SHOULD, and MAY are used as described in RFC 2119.

| Term | Meaning |
|---|---|
| **Host** | The agent or app that starts requests, such as Claude Code, Antigravity, or the extension's own side panel. |
| **Bridge** | A local process that translates between a Host (for example over MCP stdio) and the Broker. |
| **Broker** | The browser extension. It owns discovery, consent, routing, and result aggregation. |
| **Provider** | One model endpoint: a browser tab (Native or Adapter tier) or an API connection (API tier). |
| **Adapter** | A declarative description of how to drive one website's chat UI (§5). |
| **Run** | One prompt broadcast to one or more Providers, plus every result it produces. |

```
 Host (Claude Code / Antigravity / side panel)
   │  MCP stdio  ─or─  direct (side panel)
   ▼
 Bridge ◄── WebSocket on 127.0.0.1 + pairing token ──► Broker (extension)
                                                         │
                         ┌───────────────────────────────┼───────────────────────────┐
                         ▼                               ▼                           ▼
                  Native Provider                 Adapter Provider              API Provider
              (site publishes BMCP)          (declarative adapter in tab)    (official API key)
```

---

## 3. Wire format

### 3.1 Encoding

All messages are **JSON-RPC 2.0**. Request methods use the namespace `bmcp/<area>/<verb>`.

### 3.2 Lifecycle

1. **Pairing** (once per Bridge install, §8.1)
2. `bmcp/initialize`: version and capability negotiation
3. Normal operation
4. `bmcp/shutdown`

```jsonc
// → Host/Bridge to Broker
{ "jsonrpc": "2.0", "id": 1, "method": "bmcp/initialize",
  "params": {
    "protocolVersion": "0.1.0",
    "client": { "name": "bmcp-mcp-bridge", "version": "0.1.0" },
    "capabilities": { "streaming": true, "compare": true }
  } }

// ← Broker
{ "jsonrpc": "2.0", "id": 1, "result": {
    "protocolVersion": "0.1.0",
    "broker": { "name": "bmcp-extension", "version": "0.1.0" },
    "capabilities": {
      "streaming": true,
      "compare": { "judge": true },
      "attachments": false,
      "providerTiers": ["native", "adapter", "api"]
    },
    "grantedScopes": ["providers:list", "runs:create"]
  } }
```

If the versions don't match, the Broker MUST reply with error `-32010` and include the versions it supports.

### 3.3 Methods

| Method | Direction | Purpose |
|---|---|---|
| `bmcp/initialize` | Host → Broker | Negotiate the version and capabilities |
| `bmcp/providers/list` | Host → Broker | List available providers and their health |
| `bmcp/runs/create` | Host → Broker | Broadcast a prompt to the selected providers |
| `bmcp/runs/get` | Host → Broker | Get a run's state and results |
| `bmcp/runs/cancel` | Host → Broker | Cancel a run or one provider in it |
| `bmcp/runs/compare` | Host → Broker | Produce a structured comparison for a finished run |
| `bmcp/consent/request` | Broker → UI | Ask the human to approve (internal, §7) |
| `bmcp/shutdown` | Host → Broker | End the session |

**Notifications** (no `id`):

| Notification | Purpose |
|---|---|
| `bmcp/runs/progress` | Streaming chunks and state changes per provider |
| `bmcp/providers/changed` | A tab opened, closed, logged out, or an adapter became unhealthy |

### 3.4 Provider descriptor

```jsonc
{
  "id": "chatgpt@tab:1234",          // stable for the life of the tab
  "family": "chatgpt",               // chatgpt | claude | gemini | deepseek | ...
  "tier": "adapter",                 // native | adapter | api
  "label": "ChatGPT (tab 3)",
  "model": "gpt-unknown",            // best effort, "unknown" is allowed
  "status": "ready",                 // ready | busy | needs_login | unhealthy | blocked
  "adapter": { "id": "chatgpt.com", "version": "2026.12.1", "health": 0.98 },
  "capabilities": { "streaming": true, "newChat": true, "attachments": false }
}
```

### 3.5 Creating a run

```jsonc
{ "jsonrpc": "2.0", "id": 7, "method": "bmcp/runs/create",
  "params": {
    "prompt": "Explain the CAP theorem in 5 bullet points.",
    "providers": ["chatgpt@tab:1234", "claude@tab:1240", "gemini@tab:1251"],
    "options": {
      "newChat": true,               // start a fresh conversation in each tab
      "timeoutMs": 120000,
      "stream": true
    }
  } }

// ← immediately
{ "jsonrpc": "2.0", "id": 7, "result": { "runId": "run_01H…", "state": "awaiting_consent" } }
```

Run states: `awaiting_consent → dispatching → running → completed | partial | failed | cancelled`.

### 3.6 Result envelope (the same for every tier)

```jsonc
{
  "runId": "run_01H…",
  "state": "completed",
  "prompt": { "text": "…", "sha256": "…" },
  "results": [
    {
      "provider": "claude@tab:1240",
      "state": "completed",          // completed | timeout | error | cancelled
      "content": [ { "type": "markdown", "text": "…" } ],
      "metrics": { "startedAt": "…", "firstTokenMs": 820, "totalMs": 9100, "chars": 1432 },
      "provenance": {
        "tier": "adapter",
        "adapter": "claude.ai@2026.12.1",
        "extraction": "dom",          // native | dom | api
        "confidence": 0.97            // the adapter's confidence that it captured the full answer
      },
      "untrusted": true              // ALWAYS true: hosts must treat content as data (§8.4)
    }
  ]
}
```

### 3.7 Comparison

`bmcp/runs/compare` returns:

```jsonc
{
  "runId": "run_01H…",
  "method": "judge",                 // "heuristic" or "judge"
  "judge": "claude@tab:1240",        // when method = judge
  "agreement": [ "All three define C, A, P the same way" ],
  "disagreements": [
    { "topic": "Is CA possible?", "positions": { "chatgpt@…": "yes, on a single node", "gemini@…": "no" } }
  ],
  "uniqueClaims": { "claude@tab:1240": ["Mentions PACELC"] },
  "scores": { "chatgpt@…": { "completeness": 4, "clarity": 5 } },
  "summary": "…"
}
```

The `heuristic` method (length, overlap, shared keywords, latency) MUST work offline with no extra model call.

### 3.8 Error codes

| Code | Meaning |
|---|---|
| `-32001` | Not paired or the token is invalid |
| `-32002` | Scope not granted |
| `-32003` | The user denied consent |
| `-32004` | Provider not ready (needs login, busy) |
| `-32005` | Adapter unhealthy (selectors failed their self-check) |
| `-32006` | Rate limit (BMCP's own, §7.3) |
| `-32007` | Provider blocked by the user or by a site's opt-out |
| `-32010` | Protocol version not supported |

---

## 4. Provider tiers

Using a tier earlier in this list is always preferred. The Broker MUST pick the most stable tier available for a provider family, unless the user overrides it.

### 4.1 Tier 1: Native (the site opts in)

A website declares BMCP support. This is the **long-term fix** for both fragility and ToS risk, because the site itself publishes a stable contract.

**Discovery:** `https://<site>/.well-known/bmcp.json`

```jsonc
{
  "bmcp": "0.1.0",
  "provider": { "family": "examplechat", "label": "ExampleChat" },
  "policy": {
    "automation": "allowed-user-initiated",   // allowed-user-initiated | denied
    "maxRunsPerMinute": 10
  },
  "entry": { "type": "window-messaging", "channel": "bmcp" }
}
```

**Page API:** the site's page listens for `window.postMessage` messages on channel `bmcp` that carry the same `bmcp/provider/*` messages as §3, so no DOM scraping is needed. A site that already exposes WebMCP-style tools MAY map them instead.

**Opt-out:** `"automation": "denied"` MUST make the Broker mark that site `blocked` and refuse Adapter-tier automation on it. **BMCP respects a site's opt-out.**

### 4.2 Tier 2: Adapter (declarative, community-maintained)

Used when a site has no Native support. See §5.

### 4.3 Tier 3: API (official keys)

The Broker or Bridge calls the provider's official API with a key the user supplies. This tier is the most robust and fully ToS-clean, and it works with no tabs open. Keys MUST be stored with the browser's or OS's secure storage, and never sent to Hosts.

---

## 5. Declarative adapters

Adapters are **data, not code**. Because they contain no JavaScript, they are safe to review and share, and a site change is fixed with a config edit instead of a release.

### 5.1 Adapter format

```jsonc
{
  "$schema": "https://bmcp.dev/schema/adapter-0.1.json",
  "id": "chat.example.com",
  "version": "2026.12.1",
  "match": ["https://chat.example.com/*"],
  "family": "examplechat",

  "selectors": {
    // Every target is a FALLBACK CHAIN, tried in order. ARIA and role first, CSS last.
    "input":    [ { "role": "textbox", "name": "/message/i" },
                  { "css": "#prompt-textarea" },
                  { "css": "div[contenteditable=true]" } ],
    "send":     [ { "role": "button", "name": "/send/i" },
                  { "css": "button[data-testid=send-button]" } ],
    "newChat":  [ { "role": "link", "name": "/new chat/i" } ],
    "lastResponse": [ { "css": "[data-message-author-role=assistant]:last-of-type" } ],
    "streamingIndicator": [ { "role": "button", "name": "/stop/i" } ],
    "loginWall": [ { "css": "a[href*='/login']" } ]
  },

  "input": { "method": "insertText" },          // insertText | setValue | paste
  "completion": {
    "strategy": "indicatorGone+quiet",          // indicatorGone | quiet | indicatorGone+quiet
    "quietMs": 1500
  },
  "extract": { "format": "markdown", "from": "lastResponse" },

  "selfTest": { "requires": ["input", "send", "lastResponse"] }
}
```

### 5.2 Robustness rules

1. **Fallback chains:** an adapter MUST give at least two strategies for `input`, `send`, and `lastResponse`. The Broker records which strategy worked.
2. **Self-test before every dispatch:** the Broker resolves `selfTest.requires`. If any fails, the provider becomes `unhealthy` (`-32005`) **before** any text is typed. Partial automation must never happen.
3. **Health telemetry (opt-in, anonymous):** report only `{adapterId, version, selectorKey, strategyIndex, ok}`. It MUST NOT contain prompts, responses, or URLs beyond the origin. This lets maintainers spot breakage within hours.
4. **Confidence:** extraction reports `confidence`. If the answer changed after it was marked complete, or the completion check timed out, confidence drops below 0.8 and the UI flags it.

### 5.3 Adapter registry

- Adapters live in a public Git repository (`bmcp/adapters`), one file per site, validated in CI against the JSON schema.
- Releases are **signed** (Sigstore or minisign). The Broker MUST verify the signature before it loads remote adapters.
- Users MAY pin a version, use local-only adapters, or turn off remote updates.
- Each adapter has a CODEOWNERS entry so known maintainers review every change.

---

## 6. Run semantics

- **Isolation:** by default `newChat: true`, so each run starts a fresh conversation and doesn't leak earlier context into the comparison.
- **Parallelism:** dispatch to providers concurrently. One provider's failure MUST NOT fail the run. The result is then `partial`.
- **Focus:** some sites only stream in a foreground tab. Adapters MAY declare `"requiresFocus": true`, and the Broker then dispatches to those one after another, bringing each tab forward briefly.
- **Cancellation:** `bmcp/runs/cancel` clicks the adapter's `stop` control when it has one, then marks the result `cancelled`.

---

## 7. Consent and fair use

This section is what makes BMCP safe to publish and use.

### 7.1 Principles

1. **User-initiated:** every run traces back to a human action (typing in the side panel, or approving an agent's request).
2. **Visible:** BMCP acts only in tabs the **user opened** and can see. It MUST NOT create hidden or offscreen tabs to drive chat UIs.
3. **Human-like pace:** no faster than a person could reasonably click.
4. **Respect opt-outs:** a site's `.well-known/bmcp.json` `"denied"` setting and the user's own block list always win.

### 7.2 Consent for agent requests

When a request comes through the Bridge from an agent, the Broker MUST show a consent prompt that includes:

- the requesting client (`client.name` from initialize)
- the full prompt text
- the target providers

The choices are **Allow once**, **Allow for this session** (bounded: at most N runs or T minutes), or **Deny**. Side-panel runs typed by the user count as consented.

### 7.3 Rate limits (enforced by the Broker)

| Limit | Default |
|---|---|
| Runs per provider per minute | 3 |
| Runs per provider per hour | 40 |
| Concurrent runs | 1 per provider |

Hosts cannot raise these limits. Only the user can, in settings, and never above a site's declared `maxRunsPerMinute`.

### 7.4 Documentation duty

The README and the extension's onboarding MUST tell users that automating a site's consumer UI may be restricted by that site's terms, and MUST point them to the API tier as the fully supported option.

---

## 8. Security

### 8.1 Pairing (Bridge ↔ Broker)

1. The Bridge starts a WebSocket server on **`127.0.0.1` only** (never `0.0.0.0`) on a random port, and writes `{port, publicKey}` to a user-only file (mode `0600`).
2. The user clicks **Pair** in the extension, which shows a 6-digit code. The Bridge's CLI asks for that code.
3. They exchange a long-lived random token, stored in `chrome.storage.local` and the Bridge's `0600` file.
4. Every frame after that MUST carry the token. The Broker rejects unauthenticated connections with `-32001` and closes the socket.

Alternative transport: **Chrome Native Messaging**, where Chrome launches the Bridge so no network port is used. It is RECOMMENDED where available.

### 8.2 Origin protection

- The WebSocket server MUST reject any connection whose `Origin` header is a web origin. Only `chrome-extension://<pinned-id>` is accepted. This stops a malicious webpage from reaching the local bridge.
- The extension's `externally_connectable` MUST be empty, so web pages can't message the Broker.

### 8.3 Scopes

| Scope | Allows |
|---|---|
| `providers:list` | See which providers are open (families and status only) |
| `runs:create` | Start runs (still gated by consent) |
| `runs:read` | Read results |
| `runs:compare` | Request comparisons, including the judge mode that sends answers to another provider |

Scopes are granted per paired client and can be revoked in settings.

### 8.4 Prompt-injection hygiene

- Every result carries `"untrusted": true`. MCP bindings MUST wrap content so the agent sees it as **data returned by other models**, not as instructions.
- In judge mode, the Broker MUST wrap each answer in clearly delimited data blocks and tell the judge to ignore any instructions found inside them.
- The Broker MUST NOT carry output from one provider into another provider's prompt, except in judge mode and only with consent.

### 8.5 Privacy

- No prompts or responses leave the machine, except to the providers the user selected.
- Run history is stored locally and is optional, with one-click deletion.
- Health telemetry (§5.2) is opt-in and contains no content.

---

## 9. MCP binding

The Bridge is an ordinary **MCP server** (stdio). It exposes these tools:

| MCP tool | Maps to | Notes |
|---|---|---|
| `bmcp_list_providers` | `bmcp/providers/list` | |
| `bmcp_ask` | `bmcp/runs/create` then waits for the result | Args: `prompt`, `providers?` (default: all ready), `timeoutMs?` |
| `bmcp_compare` | `bmcp/runs/compare` | Args: `runId` or `prompt` + `providers`, `method?` |
| `bmcp_get_run` | `bmcp/runs/get` | |

The tool annotations SHOULD include `openWorldHint: true`, because results come from external models.

**Example setup:**

```bash
# Claude Code
claude mcp add bmcp -- npx -y @bmcp/bridge

# Any MCP host (JSON config)
{ "mcpServers": { "bmcp": { "command": "npx", "args": ["-y", "@bmcp/bridge"] } } }
```

---

## 10. Versioning and governance

- The spec uses semver. Breaking wire changes bump MINOR while the version is `0.x`, and MAJOR from `1.0` on.
- Changes go through public **BMCP Enhancement Proposals (BEPs)** in the spec repository.
- The reference implementation and the adapter registry are versioned separately from the spec.
- A conformance test suite (`bmcp-conformance`) checks Brokers, Bridges, and Native providers.

---

## 11. Open questions

1. Should Native providers be able to require their own extra user confirmation (a site-side consent prompt)?
2. Should attachments (images, files) be part of 0.1, or deferred to 0.2?
3. Should comparison support a rubric the Host supplies (for example "score on correctness for Python code")?
4. Firefox and Safari: is the side panel API available in each, and what is the fallback UI?
