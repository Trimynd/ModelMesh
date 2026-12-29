import type { AdapterSelectors, ProviderFamily } from "@bmcp/protocol";
import { ADAPTERS } from "../adapters";
import type { HeuristicRepairResult } from "../shared/messages";
import { contentLink } from "./contentLink";
import { providers } from "./providers";
import { askOnProvider } from "./runs";

type Found = Partial<Record<keyof AdapterSelectors, string>>;

const VERIFY_PROMPT = "Reply with only the word OK and nothing else.";

/**
 * Self-healing when a site changes its HTML:
 *   1. heuristics in the page (free, instant)
 *   2. if still broken, ask a working model to read a privacy-safe outline of the page
 *   3. verify with a real test message before saving anything
 */
type RepairResult = { ok: boolean; method: string; found: Found; message: string };

export async function repair(f: ProviderFamily): Promise<RepairResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ctx = { aborted: false };
  const timeout = new Promise<RepairResult>((resolve) => {
    timer = setTimeout(() => (ctx.aborted = true, resolve({ ok: false, method: "timeout", found: {}, message: "Repair took too long. Open the site's tab, make sure you're logged in and on a chat page, then try again" })), 120_000);
  });
  try {
    return await Promise.race([repairInner(f, ctx), timeout]);
  } finally {
    ctx.aborted = true;
    clearTimeout(timer);
    providers.setStatus(f, "loading");
    void providers.probe(f, 4000);
  }
}

async function repairInner(f: ProviderFamily, ctx: { aborted: boolean }): Promise<RepairResult> {
  const status = (detail: string) => !ctx.aborted && providers.setStatus(f, "repairing", detail);
  const tabId = providers.tabOf(f) ?? (await providers.open(f));
  await contentLink.ensureInjected(tabId);
  status("Looking for the input, send button and answers…");

  try {
    // Step 1: heuristics
    const h = await contentLink.request<HeuristicRepairResult>(tabId, { cmd: "heuristicRepair", adapter: providers.adapter(f) });
    if (ctx.aborted) return { ok: false, method: "timeout", found: {}, message: "Timed out" };
    if (h.found.input && (await verify(f, h.found))) {
      return { ok: true, method: "heuristics", found: h.found, message: "Fixed automatically" };
    }

    // Step 2: ask another working model
    const helper = providers
      .list()
      .find((p) => p.family !== f && (p.status === "ready" || p.status === "busy"));
    if (!helper) {
      return { ok: false, method: "heuristics", found: h.found, message: "Heuristics failed and no other model tab is ready to help" };
    }
    status(`Asking ${helper.label} to read the page structure…`);
    const outline = await contentLink.request<string>(tabId, { cmd: "snapshot" });
    const prompt = [
      `Below is an outline of the interactive elements on the chat website ${ADAPTERS[f].homeUrl} (page text removed).`,
      "Find CSS selectors for: the message input box, the send button, the stop-generating button (may be absent),",
      "and the container of each AI answer message (a selector that matches ALL answer messages).",
      'Reply with ONLY a JSON object like {"input":"…","send":"…","stop":"…","response":"…"}. Use null for unknown.',
      "",
      outline.slice(0, 12000),
    ].join("\n");
    const out = await askOnProvider(helper.family, prompt, { newChat: true });
    const json = out.text.match(/\{[\s\S]*\}/)?.[0];
    if (!json) return { ok: false, method: "ai", found: {}, message: `${helper.label} did not return selectors` };
    const parsed = JSON.parse(json) as Record<string, string | null>;
    const found: Found = {};
    for (const k of ["input", "send", "stop", "response"] as const) if (parsed[k]) found[k] = String(parsed[k]);
    const merged = { ...h.found, ...found };
    if (!merged.input) {
      return { ok: false, method: "ai", found: merged, message: "No chat input box on this page. Open the tab: are you logged in and on a new-chat page?" };
    }
    if (await verify(f, merged)) return { ok: true, method: "ai", found: merged, message: `Fixed with help from ${helper.label}` };
    return { ok: false, method: "ai", found: merged, message: "Found selectors, but the test message failed" };
  } catch (e) {
    return { ok: false, method: "error", found: {}, message: (e as Error).message };
  }
}

/** Save the candidate selectors, run a real test question, and roll back if it fails. */
async function verify(f: ProviderFamily, found: Found): Promise<boolean> {
  const previous = providers.getOverride(f);
  await providers.saveOverride(f, found);
  providers.setStatus(f, "ready", "Testing the fix…");
  try {
    const out = await askOnProvider(f, VERIFY_PROMPT, { newChat: true });
    if (/\bok\b/i.test(out.text)) return true;
  } catch {
    /* fall through to rollback */
  }
  await providers.setOverride(f, previous);
  return false;
}
