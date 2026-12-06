/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Asks for the portable passphrase on a PC where this data folder is locked, before anything reads a key.
import * as path from "node:path";
import { BrowserWindow, nativeTheme } from "electron";
import { WrongPassphraseError, type PortableKeys } from "./portableKeys";

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Unlock OpenCursor</title><style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1d1d1f;--dim:#6e6e73;--line:#d2d2d7;--accent:#10a37f;--err:#c0392b}
@media (prefers-color-scheme:dark){:root{--bg:#1c1c1e;--fg:#f5f5f7;--dim:#a1a1a6;--line:#3a3a3c;--err:#ff6b5b}}
*{box-sizing:border-box}html,body{overflow:hidden}body{margin:0;padding:26px 28px;background:var(--bg);color:var(--fg);font:13px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
h1{font-size:17px;margin:0 0 6px}p{margin:0 0 16px;color:var(--dim)}
input{width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:14px}
input:focus{outline:2px solid var(--accent);outline-offset:-1px;border-color:transparent}
.err{min-height:20px;margin:8px 0 4px;color:var(--err)}.row{display:flex;gap:8px;justify-content:flex-end;margin-top:8px}
button{padding:8px 14px;border-radius:8px;border:1px solid var(--line);background:transparent;color:inherit;font:inherit;cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}button:disabled{opacity:.6;cursor:default}
</style></head><body>
<h1>Unlock your keys</h1>
<p>This OpenCursor data folder protects its API keys, logins and browser sign-ins with a passphrase. Enter it once to use them on this computer.</p>
<form id="f"><input id="p" type="password" autocomplete="current-password" aria-label="Passphrase" placeholder="Passphrase" autofocus>
<div class="err" id="e" role="alert"></div>
<div class="row"><button type="button" id="s">Skip</button><button class="primary" id="u" type="submit">Unlock</button></div></form>
<script>
const f=document.getElementById('f'),p=document.getElementById('p'),e=document.getElementById('e'),u=document.getElementById('u'),s=document.getElementById('s');
f.addEventListener('submit',async ev=>{ev.preventDefault();if(!p.value)return;u.disabled=s.disabled=true;e.textContent='Checking…';
const r=await window.ocUnlock.submit(p.value);if(r.ok){e.textContent='Unlocked. Restarting…';return}
e.textContent=r.error||'Could not unlock.';u.disabled=s.disabled=false;p.select()});
s.addEventListener('click',()=>{if(confirm('Without the passphrase, API keys, logins and browser sign-ins stay unavailable on this computer until you unlock (Settings > Portable data).'))window.ocUnlock.skip()});
</script></body></html>`;

/**
 * Resolves "unlocked" (the app must restart to load the key) or "skipped" (start without keys). The window only hides: closing
 * the app's last window would quit it, so the caller calls dispose() once the main window is up.
 */
export function showUnlockWindow(keys: PortableKeys, preloadDir: string, icon?: string): Promise<{ result: "unlocked" | "skipped"; dispose(): void }> {
  return new Promise(resolve => {
    let done = false;
    const dispose = () => { if (!win.isDestroyed()) win.destroy(); };
    const finish = (result: "unlocked" | "skipped") => { if (done) return; done = true; if (!win.isDestroyed()) win.hide(); resolve({ result, dispose }); };
    const win = new BrowserWindow({
      width: 460, height: 262, useContentSize: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, show: false, autoHideMenuBar: true,
      title: "Unlock OpenCursor", icon, backgroundColor: nativeTheme.shouldUseDarkColors ? "#1c1c1e" : "#ffffff",
      webPreferences: { preload: path.join(preloadDir, "unlock-preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, devTools: false },
    });
    win.setMenu(null);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", event => event.preventDefault());
    win.webContents.ipc.handle("portable:unlock", async (_event, passphrase: unknown) => {
      try {
        keys.unlock(String(passphrase ?? ""));
        setTimeout(() => finish("unlocked"), 300);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof WrongPassphraseError ? error.message : `Could not unlock: ${(error as Error).message}` };
      }
    });
    win.webContents.ipc.handle("portable:skip", () => { finish("skipped"); });
    win.on("close", event => { if (!win.isDestroyed() && !done) { event.preventDefault(); finish("skipped"); } });
    win.once("ready-to-show", () => win.show());
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
  });
}
