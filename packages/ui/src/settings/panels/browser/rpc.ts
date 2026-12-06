/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Request/reply channel to the desktop browser host: page -> core SettingsPanel ("browserRpc") -> BrowserHost.settings().
import { vscode } from "../../../shared/vscode";

interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
const pending = new Map<string, Pending>();
let listening = false;
let counter = 0;

function listen(): void {
  if (listening) return;
  listening = true;
  window.addEventListener("message", event => {
    const m = event.data as { type?: string; requestId?: string; result?: unknown; error?: string } | undefined;
    if (m?.type !== "browserRpcResult" || !m.requestId) return;
    const p = pending.get(m.requestId);
    if (!p) return;
    pending.delete(m.requestId);
    clearTimeout(p.timer);
    if (m.error) p.reject(new Error(m.error)); else p.resolve(m.result);
  });
}

export function browserRpc<T = unknown>(op: string, args?: unknown, timeoutMs = 30_000): Promise<T> {
  listen();
  const requestId = `br-${Date.now().toString(36)}-${++counter}`;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error("The browser did not answer in time.")); }, timeoutMs);
    pending.set(requestId, { resolve: resolve as (v: unknown) => void, reject, timer });
    vscode.postMessage({ type: "browserRpc", requestId, op, args });
  });
}
