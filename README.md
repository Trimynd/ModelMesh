# BMCP: Browser Model Context Protocol

> **Ask once. Compare every AI. Get the best answer.**
> A browser extension that sends one question to ChatGPT, Gemini, DeepSeek and Claude in your open tabs, collects every answer, and has one model judge them into a single best answer. It includes an MCP server, so Claude Code, Antigravity and other agents can use it too.

**Status:** v0.1 first draft. See [SPEC.md](SPEC.md) for the protocol.

## Quick start (test it)

```bash
npm install
npm run build
```

**1. Load the extension**
1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick `packages/extension/dist`.
3. Click the BMCP icon in the toolbar to open the side panel.

**2. Open the models.** Log in to chatgpt.com, gemini.google.com, chat.deepseek.com and claude.ai in normal tabs, or click **Open** on a model in the side panel.

**3. Ask.** Pick the models, type a question, and press **Ask** (or ⌘/Ctrl+Enter). Answers stream into cards, then the judge writes the **Best answer**, **Agree**, **Differ** and **Strongest** sections.

If a site changed its layout, its card shows **Needs repair**. Click **Repair** to fix it.

**4. Optional: use it from Claude Code or Antigravity**
```bash
node packages/bridge/dist/cli.js serve      # prints a 6-digit pairing code
# Side panel → Settings → enter the code → Pair
claude mcp add bmcp -- node "$(pwd)/packages/bridge/dist/cli.js" mcp
```
Then ask Claude Code: *"Use bmcp_ask to ask all models: …"*. You approve each request in the side panel.

## How it works

```
Claude Code / Antigravity ──MCP stdio──► bridge (Node) ◄──paired WebSocket──► extension
                                         ├ REST /api/*                       ├ background: providers, runs, judge, repair, consent
                                         └ 127.0.0.1 only                    ├ content script per AI tab (types, sends, reads)
                                                                             └ React side panel
```

| Package | What it is |
|---|---|
| `packages/protocol` | Shared BMCP types, JSON-RPC methods, error codes, judge prompt |
| `packages/extension` | Chrome MV3 extension: background service worker, content script, React side panel, site adapters |
| `packages/bridge` | Local backend (Express + WebSocket) and MCP server (`bmcp_ask`, `bmcp_list_models`, `bmcp_get_run`, `bmcp_cancel_run`) |

**Site adapters are data.** `packages/extension/src/adapters/index.ts` holds the selectors for each site, each as a fallback chain. When a site changes, **Repair** first tries heuristics. If those fail, it asks another open model to read a text-free outline of the page. It saves the fix only after a real test message works.

## Safety by design
- Acts only in tabs you opened, and only when you ask. Agent requests need your approval.
- Fair-use limits: at most 5 questions per site per minute, and one job at a time per site.
- The bridge listens on 127.0.0.1 only, uses a pairing code and token, accepts WebSocket connections only from the pinned extension origin, and rejects web-page origins with 403.
- Model answers are treated as untrusted data: they're rendered without HTML, fenced for agents, and the judge is told to ignore instructions inside them.

## Responsible use
Automating a site's consumer chat UI may be restricted by that site's terms. BMCP is meant for personal use, at a human pace, on your own logged-in tabs.

## License
Apache-2.0
