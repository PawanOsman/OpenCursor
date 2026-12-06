/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { BrowserWindow, screen } from "electron";
import type { ComputerRect } from "@opencursor/core/agent/computer/types";
import { INDICATOR_TITLE } from "./platform";

export { INDICATOR_TITLE };

export interface IndicatorLike {
  /** `area` is the controlled display in DIP coordinates (the pill sits at its top centre). */
  show(label: string, area?: ComputerRect, fullAccess?: boolean): void;
  update(label: string, fullAccess?: boolean): void;
  /** Replaces the text for `ms` ("Stopped"), then hides. */
  flash(text: string, ms: number): void;
  hide(): void;
  dispose(): void;
}

export const STOP_URL = "oc-stop:";
const WIDTH = 460;
const HEIGHT = 46;

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[ch] as string));

/** Static page of the pill. No scripts: text updates come from the main process, Stop is a link intercepted by will-navigate. */
export function indicatorHtml(label: string, fullAccess = false): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'none'">
<title>${INDICATOR_TITLE}</title>
<style>
html,body{margin:0;height:100%;background:transparent;color:#e8e8e8;font:13px/1.3 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;overflow:hidden;user-select:none}
.pill{box-sizing:border-box;height:100%;display:flex;align-items:center;gap:10px;padding:0 8px 0 14px;border:1px solid rgb(240 112 112 / .4);border-radius:14px;background:linear-gradient(rgb(240 112 112 / .08),rgb(240 112 112 / .08)),#272727}
.full .pill{border-color:rgb(240 112 112 / .65);background:linear-gradient(rgb(240 112 112 / .14),rgb(240 112 112 / .14)),#272727}
.badge{display:none;flex:none;color:#e0b04a;background:rgb(224 176 74 / .14);border:1px solid rgb(224 176 74 / .35);font-weight:500;font-size:11px;line-height:16px;padding:0 8px;border-radius:999px}
.full .badge{display:inline-block}
.dot{width:8px;height:8px;border-radius:50%;background:#f07070;flex:none;animation:p 1.4s ease-in-out infinite}
@keyframes p{50%{opacity:.35}}
@media (prefers-reduced-motion:reduce){.dot{animation:none}}
.txt{flex:1;min-width:0;display:flex;flex-direction:column}
.txt b{font-weight:600;white-space:nowrap}
.txt span{color:#a0a0a0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
a{flex:none;color:#f07070;background:rgb(240 112 112 / .12);border:1px solid rgb(240 112 112 / .35);text-decoration:none;font-weight:600;padding:5px 14px;border-radius:8px}
a:hover{background:rgb(240 112 112 / .22)}
</style></head><body class="${fullAccess ? "full" : ""}"><div class="pill" role="status" aria-live="polite"><span class="dot"></span><span class="badge" id="b">Full access</span><div class="txt"><b id="t">${INDICATOR_TITLE}</b><span id="a">${escapeHtml(label)}</span></div><a href="${STOP_URL}" id="s" aria-label="Stop computer control">Stop</a></div></body></html>`;
}

export class ElectronIndicator implements IndicatorLike {
  private window?: BrowserWindow;
  private flashTimer?: ReturnType<typeof setTimeout>;
  /** The pill shows a flash text: its title was replaced and its Stop button hidden, so it cannot be reused for a run. */
  private flashed = false;

  constructor(private readonly onStop: () => void) {}

  show(label: string, area?: ComputerRect, fullAccess = false): void {
    this.clearFlash();
    if (this.flashed) this.hide();
    if (this.window && !this.window.isDestroyed()) { this.update(label, fullAccess); this.place(area); this.window.showInactive(); return; }
    const win = new BrowserWindow({
      width: WIDTH, height: HEIGHT, show: false, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, focusable: false, alwaysOnTop: true, hasShadow: false, transparent: true, backgroundColor: "#00000000", title: INDICATOR_TITLE,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
    });
    this.window = win;
    win.setAlwaysOnTop(true, "screen-saver");
    win.setContentProtection(true);
    win.setMenuBarVisibility(false);
    if (process.platform === "darwin") win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    const stop = (event: { preventDefault(): void }, url: string) => { if (url.startsWith(STOP_URL)) { event.preventDefault(); this.onStop(); } else event.preventDefault(); };
    win.webContents.on("will-navigate", stop);
    win.webContents.on("will-frame-navigate", event => stop(event, event.url));
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.on("closed", () => { if (this.window === win) this.window = undefined; });
    this.place(area);
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(indicatorHtml(label, fullAccess))}`).then(() => { if (!win.isDestroyed()) win.showInactive(); }).catch(() => undefined);
  }

  private place(area?: ComputerRect): void {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    const bounds = area ?? screen.getPrimaryDisplay().workArea;
    win.setBounds({ x: Math.round(bounds.x + (bounds.width - WIDTH) / 2), y: Math.round(bounds.y + 8), width: WIDTH, height: HEIGHT });
  }

  update(label: string, fullAccess = false): void {
    const win = this.window;
    if (!win || win.isDestroyed() || win.webContents.isLoading()) return;
    void win.webContents.executeJavaScript(`document.getElementById("a").textContent=${JSON.stringify(label.slice(0, 160))};document.body.className=${fullAccess ? '"full"' : '""'}`).catch(() => undefined);
  }

  flash(text: string, ms: number): void {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    this.clearFlash();
    this.flashed = true;
    void win.webContents.executeJavaScript(`document.getElementById("t").textContent=${JSON.stringify(text)};document.getElementById("a").textContent="";document.getElementById("s").style.display="none"`).catch(() => undefined);
    this.flashTimer = setTimeout(() => this.hide(), ms);
    this.flashTimer.unref?.();
  }

  private clearFlash(): void { if (this.flashTimer) { clearTimeout(this.flashTimer); this.flashTimer = undefined; } }

  hide(): void {
    this.clearFlash();
    this.flashed = false;
    const win = this.window;
    this.window = undefined;
    if (win && !win.isDestroyed()) win.destroy();
  }

  dispose(): void { this.hide(); }
}

export class NoopIndicator implements IndicatorLike {
  show(): void { /* smoke runs never create windows */ }
  update(): void { /* noop */ }
  flash(): void { /* noop */ }
  hide(): void { /* noop */ }
  dispose(): void { /* noop */ }
}
