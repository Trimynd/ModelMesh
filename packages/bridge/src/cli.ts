#!/usr/bin/env node
import { loadConfig, log } from "./config";
import { runMcp } from "./mcp/server";
import { startServer } from "./server";
import { RemoteApi } from "./services/runService";

const cmd = process.argv[2] ?? "help";
const cfg = loadConfig();

async function serve() {
  const { link } = await startServer(cfg);
  log(`bridge listening on http://127.0.0.1:${cfg.port}`);
  if (!cfg.token) log("not paired yet");
  log(`pairing code: ${link.pairingCode}  (open the BMCP side panel → Settings → enter this code; valid 10 min)`);
}

async function mcp() {
  try {
    const { api } = await startServer(cfg);
    log(`MCP mode, bridge on 127.0.0.1:${cfg.port}`);
    await runMcp(api);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
    const fresh = loadConfig();
    if (!fresh.token) throw new Error("Port is in use, but this machine is not paired. Run `bmcp-bridge serve` first.");
    log("another bridge owns the port, so using it over HTTP");
    await runMcp(new RemoteApi(`http://127.0.0.1:${cfg.port}`, fresh.token));
  }
}

const help = `bmcp-bridge: local bridge + MCP server for the BMCP browser extension

  bmcp-bridge serve   start the bridge and print a pairing code (run once to pair)
  bmcp-bridge mcp     run as an MCP server over stdio (for Claude Code, Antigravity, …)

  Claude Code:  claude mcp add bmcp -- npx -y @bmcp/bridge mcp
`;

(cmd === "serve" ? serve() : cmd === "mcp" ? mcp() : Promise.resolve(process.stdout.write(help))).catch((e) => {
  log((e as Error).message);
  process.exit(1);
});
