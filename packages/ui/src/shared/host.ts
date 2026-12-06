/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/**
 * Which application renders the shared UI. The desktop app marks its documents
 * with <html data-host="desktop">; everything else is the VS Code webview.
 */
export type HostKind = "vscode" | "desktop";

export function detectHost(): HostKind {
  if (typeof document === "undefined") return "vscode";
  return document.documentElement.dataset.host === "desktop" ? "desktop" : "vscode";
}

export const host: HostKind = detectHost();
export const isDesktop = host === "desktop";

/** Host-specific wording for places that describe where data lives. */
export const hostCopy = isDesktop
  ? {
    product: "OpenCursor Desktop",
    tagline: "AI coding agent for your computer — local, open source.",
    localStorage: "Conversations, settings and workspace context are stored on this device (the app's data folder).",
    secretStorage: "API keys and OAuth tokens are encrypted with the OS credential store, never kept in plain-text settings or synced files.",
    keyStorage: "Keys stay in the app's encrypted storage. Only their names appear here.",
    keyStored: "Keys are stored in the app's encrypted storage.",
    tokenPasteHint: "Paste your provider access token to connect this account. It will be saved in the app's encrypted storage.",
    callbackHint: "After signing in, if the browser cannot return to OpenCursor, paste the full callback URL from its address bar below.",
    providersDesc: "Manage the AI providers, API keys and OAuth accounts this app talks to.",
  }
  : {
    product: "OpenCursor",
    tagline: "AI coding agent chat inside VS Code — local, open source.",
    localStorage: "Conversations, settings and workspace context are stored on this device (VS Code global storage).",
    secretStorage: "API keys and OAuth tokens are kept in the OS secret store (VS Code SecretStorage), never in plain-text settings or synced files.",
    keyStorage: "Keys stay in VS Code's secure storage. Only their names appear here.",
    keyStored: "Keys are stored in VS Code's secure storage.",
    tokenPasteHint: "Paste your provider access token to connect this account. It will be saved in VS Code's secure storage.",
    callbackHint: "After signing in, if the browser cannot return to VS Code, paste the full callback URL from its address bar below.",
    providersDesc: "Manage the AI providers, API keys and OAuth accounts this extension talks to.",
  };
