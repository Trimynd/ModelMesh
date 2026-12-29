import type { AdapterConfig, ProviderFamily } from "@bmcp/protocol";

/**
 * Bundled site adapters. These are DATA, not code: when a site changes its HTML,
 * only these selectors need to change, or the in-app Repair writes an override.
 * Each selector list is a fallback chain, tried top to bottom.
 */
export const ADAPTERS: Record<ProviderFamily, AdapterConfig> = {
  chatgpt: {
    id: "chatgpt.com",
    family: "chatgpt",
    label: "ChatGPT",
    version: "2026.12.0",
    match: ["https://chatgpt.com/*", "https://chat.openai.com/*"],
    homeUrl: "https://chatgpt.com/",
    newChatUrl: "https://chatgpt.com/",
    selectors: {
      input: [{ css: "#prompt-textarea" }, { css: "div.ProseMirror[contenteditable='true']" }, { css: "textarea" }],
      send: [
        { css: "button[data-testid='send-button']" },
        { css: "#composer-submit-button" },
        { role: "button", name: "send" },
      ],
      stop: [
        { css: "button[data-testid='stop-button']" },
        { css: "#composer-submit-button[aria-label*='Stop']" },
        { css: "button[aria-label*='Stop streaming']" },
        { css: ".result-streaming" },
      ],
      response: [
        { css: "[data-message-author-role='assistant']" },
        { css: "[data-turn='assistant']" },
        { css: "article[data-testid^='conversation-turn'] .markdown" },
        { css: "div.markdown" },
        { css: ".prose" },
      ],
      loginWall: [{ css: "button[data-testid='login-button']" }, { css: "a[href*='auth/login']" }],
    },
    input: { method: "insertText" },
    submit: { method: "clickThenEnter" },
    completion: { quietMs: 4000, timeoutMs: 240000 },
  },

  gemini: {
    id: "gemini.google.com",
    family: "gemini",
    label: "Gemini",
    version: "2026.12.0",
    match: ["https://gemini.google.com/*"],
    homeUrl: "https://gemini.google.com/app",
    newChatUrl: "https://gemini.google.com/app",
    selectors: {
      input: [
        { css: "rich-textarea .ql-editor[contenteditable='true']" },
        { css: "div.ql-editor[contenteditable='true']" },
        { css: "[contenteditable='true'][role='textbox']" },
      ],
      send: [{ css: "button.send-button" }, { css: "button[aria-label*='Send']" }, { role: "button", name: "send" }],
      stop: [{ css: "button[aria-label*='Stop']" }, { css: "mat-icon[fonticon='stop']" }, { css: "[class*='stop-icon']" }],
      response: [{ css: "model-response message-content" }, { css: "message-content" }, { css: ".model-response-text" }],
      loginWall: [{ css: "a[href*='accounts.google.com/ServiceLogin']" }, { text: "Sign in", tag: "a" }],
    },
    input: { method: "insertText" },
    submit: { method: "clickThenEnter" },
    completion: { quietMs: 3500, timeoutMs: 240000 },
  },

  deepseek: {
    id: "chat.deepseek.com",
    family: "deepseek",
    label: "DeepSeek",
    version: "2026.12.0",
    match: ["https://chat.deepseek.com/*"],
    homeUrl: "https://chat.deepseek.com/",
    newChatUrl: "https://chat.deepseek.com/",
    selectors: {
      input: [{ css: "textarea#chat-input" }, { css: "textarea[placeholder]" }, { css: "textarea" }],
      send: [{ css: "div[role='button'][aria-disabled='false']:has(svg)" }, { role: "button", name: "send" }],
      stop: [], // DeepSeek: completion detected by silence
      response: [{ css: ".ds-markdown" }, { css: "[class*='markdown']" }],
      loginWall: [{ css: "input[type='password']" }],
    },
    input: { method: "setValue" },
    submit: { method: "enter" },
    completion: { quietMs: 3000, timeoutMs: 240000 },
  },

  claude: {
    id: "claude.ai",
    family: "claude",
    label: "Claude",
    version: "2026.12.0",
    match: ["https://claude.ai/*"],
    homeUrl: "https://claude.ai/new",
    newChatUrl: "https://claude.ai/new",
    selectors: {
      input: [
        { css: "div.ProseMirror[contenteditable='true']" },
        { css: "[contenteditable='true'][role='textbox']" },
        { css: "div[contenteditable='true']" },
      ],
      send: [{ css: "button[aria-label='Send message']" }, { css: "button[aria-label*='Send']" }, { role: "button", name: "send" }],
      stop: [{ css: "button[aria-label*='Stop']" }, { css: "[data-is-streaming='true']" }],
      response: [{ css: ".font-claude-response" }, { css: ".font-claude-message" }, { css: "[data-is-streaming] .standard-markdown" }],
      loginWall: [{ css: "input[type='email']" }, { text: "Continue with Google", tag: "button" }],
    },
    input: { method: "insertText" },
    submit: { method: "clickThenEnter" },
    completion: { quietMs: 3000, timeoutMs: 240000 },
  },
};

export const FAMILIES = Object.keys(ADAPTERS) as ProviderFamily[];

export function familyForUrl(url: string | undefined): ProviderFamily | null {
  if (!url) return null;
  for (const f of FAMILIES) {
    for (const pattern of ADAPTERS[f].match) {
      const prefix = pattern.replace(/\*$/, "");
      if (url.startsWith(prefix)) return f;
    }
  }
  return null;
}
