import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BMCP_DEFAULT_PORT } from "@bmcp/protocol";

export interface BridgeConfig {
  port: number;
  token: string | null; // shared secret with the extension (and local HTTP clients)
  extensionOrigin: string | null; // pinned chrome-extension://<id> after pairing
}

const dir = join(homedir(), ".bmcp");
const file = join(dir, "bridge.json");

export function loadConfig(): BridgeConfig {
  const base: BridgeConfig = { port: Number(process.env.BMCP_PORT) || BMCP_DEFAULT_PORT, token: null, extensionOrigin: null };
  if (!existsSync(file)) return base;
  try {
    return { ...base, ...JSON.parse(readFileSync(file, "utf8")) };
  } catch {
    return base;
  }
}

export function saveConfig(c: BridgeConfig) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(c, null, 2), { mode: 0o600 });
  chmodSync(file, 0o600);
}

export const log = (...a: unknown[]) => console.error("[bmcp]", ...a); // stderr: stdout belongs to MCP
