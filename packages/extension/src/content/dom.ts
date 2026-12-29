import type { SelectorStrategy } from "@bmcp/protocol";

/** Is the element rendered and not hidden? */
export function isVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return true;
  if (!el.isConnected) return false;
  const style = getComputedStyle(el);
  if (style.visibility === "hidden" || style.display === "none") return false;
  return el.getClientRects().length > 0;
}

function accessibleName(el: Element): string {
  return (
    el.getAttribute("aria-label") ||
    el.getAttribute("title") ||
    el.getAttribute("data-testid") ||
    (el as HTMLElement).innerText ||
    ""
  ).trim();
}

const IMPLICIT_ROLES: Record<string, string> = {
  button: "button,[role='button'],input[type='submit']",
  textbox: "textarea,[contenteditable='true'],[role='textbox'],input[type='text']",
  link: "a[href],[role='link']",
};

// Some apps render their composer inside open shadow roots: search those too (cached, cheap).
let shadowCache: { at: number; roots: ShadowRoot[] } = { at: 0, roots: [] };
export function shadowRoots(): ShadowRoot[] {
  if (Date.now() - shadowCache.at < 2000) return shadowCache.roots;
  const roots: ShadowRoot[] = [];
  const visit = (root: Document | ShadowRoot) => {
    for (const el of Array.from(root.querySelectorAll("*"))) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); }
  };
  visit(document);
  shadowCache = { at: Date.now(), roots };
  return roots;
}

export function deepQueryAll(css: string): Element[] {
  const found = Array.from(document.querySelectorAll(css));
  if (found.length) return found;
  for (const r of shadowRoots()) found.push(...Array.from(r.querySelectorAll(css)));
  return found;
}

function resolveOne(s: SelectorStrategy): Element[] {
  try {
    if ("css" in s) return deepQueryAll(s.css);
    if ("role" in s) {
      const sel = IMPLICIT_ROLES[s.role] ?? `[role='${s.role}']`;
      const re = s.name ? new RegExp(s.name, "i") : null;
      return Array.from(document.querySelectorAll(sel)).filter((el) => !re || re.test(accessibleName(el)));
    }
    if ("text" in s) {
      const needle = s.text.toLowerCase();
      return Array.from(document.querySelectorAll(s.tag ?? "*")).filter(
        (el) => el.children.length < 3 && (el as HTMLElement).innerText?.trim().toLowerCase() === needle,
      );
    }
  } catch {
    /* an invalid selector counts as no match */
  }
  return [];
}

/** First strategy in the chain that matches anything visible wins. */
export function resolveAll(chain: SelectorStrategy[], requireVisible = true): Element[] {
  for (const s of chain) {
    const found = resolveOne(s).filter((el) => !requireVisible || isVisible(el));
    if (found.length) return found;
  }
  return [];
}

export function resolveFirst(chain: SelectorStrategy[], requireVisible = true): Element | null {
  return resolveAll(chain, requireVisible)[0] ?? null;
}

export function resolveLast(chain: SelectorStrategy[]): Element | null {
  const all = resolveAll(chain, false);
  return all[all.length - 1] ?? null;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function waitFor<T>(fn: () => T | null | undefined | false, timeoutMs: number, everyMs = 250): Promise<T | null> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(everyMs);
  }
}

// ───────────── Typing text the way a framework (React / ProseMirror / Quill) will notice ─────────────

function textOf(el: Element): string {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value;
  return (el as HTMLElement).innerText ?? "";
}

function setNativeValue(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter ? setter.call(el, value) : (el.value = value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

const normalize = (s: string) => s.replace(/\s+/g, " ").trim();

export async function insertText(el: Element, text: string, method: "insertText" | "setValue"): Promise<boolean> {
  const html = el as HTMLElement;
  html.focus();
  await sleep(50);
  const probe = normalize(text).slice(0, 40);
  const ok = () => normalize(textOf(el)).includes(probe);

  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    if (method === "insertText") {
      el.select();
      document.execCommand("insertText", false, text);
      if (ok()) return true;
    }
    setNativeValue(el, text);
    return ok();
  }

  // contenteditable: select existing content, then insert as if typed
  const sel = window.getSelection();
  sel?.removeAllRanges();
  const range = document.createRange();
  range.selectNodeContents(html);
  sel?.addRange(range);
  document.execCommand("insertText", false, text);
  await sleep(80);
  if (ok()) return true;

  // Fallback 1: synthetic paste (ProseMirror and Quill both handle it)
  try {
    const dt = new DataTransfer();
    dt.setData("text/plain", text);
    html.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    await sleep(80);
    if (ok()) return true;
  } catch {
    /* ignore */
  }

  // Fallback 2: beforeinput / input events
  html.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: text, bubbles: true, cancelable: true }));
  html.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: text, bubbles: true }));
  await sleep(80);
  if (ok()) return true;

  // Fallback 3: write paragraphs directly (Quill/ProseMirror observe DOM mutations). textContent only: no HTML injection.
  html.replaceChildren(
    ...text.split("\n").map((line) => {
      const p = document.createElement("p");
      if (line) p.textContent = line;
      else p.appendChild(document.createElement("br"));
      return p;
    }),
  );
  html.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: text, bubbles: true }));
  await sleep(150);
  return ok();
}

export function pressEnter(el: Element) {
  const opts: KeyboardEventInit = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
  el.dispatchEvent(new KeyboardEvent("keydown", opts));
  el.dispatchEvent(new KeyboardEvent("keypress", opts));
  el.dispatchEvent(new KeyboardEvent("keyup", opts));
}

export function isEnabled(el: Element): boolean {
  return !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true";
}

export function clickElement(el: Element) {
  const h = el as HTMLElement;
  const opts = { bubbles: true, cancelable: true, view: window } as const;
  h.dispatchEvent(new PointerEvent("pointerdown", opts));
  h.dispatchEvent(new MouseEvent("mousedown", opts));
  h.dispatchEvent(new PointerEvent("pointerup", opts));
  h.dispatchEvent(new MouseEvent("mouseup", opts));
  h.click();
}

// ───────────── DOM → Markdown (so answers keep headings, lists and code) ─────────────

const SKIP = new Set(["BUTTON", "SVG", "STYLE", "SCRIPT", "NOSCRIPT", "TEMPLATE", "INPUT", "TEXTAREA"]);

export function toMarkdown(root: Element): string {
  const out: string[] = [];
  const walk = (node: Node, ctx: { list?: "ul" | "ol"; index?: number; depth: number }): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (!(node instanceof Element)) return "";
    if (SKIP.has(node.tagName.toUpperCase())) return "";
    const tag = node.tagName.toLowerCase();
    const kids = (c = ctx) => Array.from(node.childNodes).map((n) => walk(n, c)).join("");
    switch (tag) {
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6":
        return `\n\n${"#".repeat(Math.min(+tag[1] + 1, 4))} ${kids().trim()}\n\n`;
      case "p": return `\n\n${kids().trim()}\n\n`;
      case "br": return "\n";
      case "hr": return "\n\n---\n\n";
      case "strong": case "b": { const t = kids().trim(); return t ? `**${t}**` : ""; }
      case "em": case "i": { const t = kids().trim(); return t ? `*${t}*` : ""; }
      case "code":
        return node.closest("pre") ? kids() : `\`${kids()}\``;
      case "pre": {
        const codeEl = node.querySelector("code");
        const lang = (codeEl?.className.match(/language-([\w+-]+)/) ?? [])[1] ?? "";
        return `\n\n\`\`\`${lang}\n${(codeEl ?? node).textContent?.replace(/\n$/, "")}\n\`\`\`\n\n`;
      }
      case "ul": case "ol": {
        let i = 0;
        const items = Array.from(node.children)
          .filter((c) => c.tagName === "LI")
          .map((li) => {
            i++;
            const body = Array.from(li.childNodes).map((n) => walk(n, { list: tag as "ul" | "ol", index: i, depth: ctx.depth + 1 })).join("").trim();
            const bullet = tag === "ol" ? `${i}.` : "-";
            return `${"  ".repeat(ctx.depth)}${bullet} ${body.replace(/\n\n+/g, "\n")}`;
          });
        return `\n\n${items.join("\n")}\n\n`;
      }
      case "blockquote": return `\n\n> ${kids().trim().replace(/\n/g, "\n> ")}\n\n`;
      case "a": {
        const t = kids().trim();
        const href = node.getAttribute("href") ?? "";
        return /^https?:/.test(href) && t && t !== href ? `[${t}](${href})` : t;
      }
      case "table": {
        const rows = Array.from(node.querySelectorAll("tr")).map((tr) =>
          `| ${Array.from(tr.children).map((c) => (c.textContent ?? "").trim().replace(/\|/g, "\\|")).join(" | ")} |`,
        );
        if (rows.length > 1) rows.splice(1, 0, `|${" --- |".repeat(node.querySelector("tr")!.children.length)}`);
        return `\n\n${rows.join("\n")}\n\n`;
      }
      default: {
        const t = kids();
        const display = node instanceof HTMLElement ? getComputedStyle(node).display : "inline";
        return display === "block" || display === "flex" || display === "grid" ? `\n${t}\n` : t;
      }
    }
  };
  out.push(walk(root, { depth: 0 }));
  return out.join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ───────────── Selector generation (for Repair) ─────────────

const looksGenerated = (s: string) => /\d{3,}|[a-f0-9]{6,}|^:|__|css-/.test(s);

export function uniqueSelector(el: Element): string {
  const esc = (s: string) => CSS.escape(s);
  if (el.id && !looksGenerated(el.id)) return `#${esc(el.id)}`;
  const tag = el.tagName.toLowerCase();
  for (const attr of ["data-testid", "aria-label", "name", "placeholder"]) {
    const v = el.getAttribute(attr);
    if (v && v.length < 60) {
      const sel = `${tag}[${attr}="${v.replace(/"/g, '\\"')}"]`;
      if (document.querySelectorAll(sel).length === 1) return sel;
    }
  }
  if (el.getAttribute("contenteditable") === "true") {
    const sel = `${tag}[contenteditable="true"]`;
    if (document.querySelectorAll(sel).length === 1) return sel;
  }
  const classes = Array.from(el.classList).filter((c) => c.length < 30 && !looksGenerated(c)).slice(0, 3);
  if (classes.length) {
    const sel = `${tag}.${classes.map(esc).join(".")}`;
    if (document.querySelectorAll(sel).length === 1) return sel;
  }
  // Fall back to a short structural path
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== document.body && parts.length < 5) {
    const parent: Element | null = cur.parentElement;
    const t = cur.tagName.toLowerCase();
    if (!parent) break;
    const same = Array.from(parent.children).filter((c) => c.tagName === cur!.tagName);
    parts.unshift(same.length > 1 ? `${t}:nth-of-type(${same.indexOf(cur) + 1})` : t);
    const sel = parts.join(" > ");
    if (document.querySelectorAll(sel).length === 1) return sel;
    cur = parent;
  }
  return parts.join(" > ");
}

/** A selector that matches a *family* of elements (all assistant messages), from shared class tokens. */
export function groupSelector(el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  for (const c of Array.from(el.classList)) {
    if (looksGenerated(c)) continue;
    const sel = `${tag}.${CSS.escape(c)}`;
    const n = document.querySelectorAll(sel).length;
    if (n >= 1 && n < 200) return sel;
  }
  for (const attr of Array.from(el.attributes)) {
    if (attr.name.startsWith("data-") && attr.value.length < 40) return `${tag}[${attr.name}="${attr.value}"]`;
  }
  return null;
}
