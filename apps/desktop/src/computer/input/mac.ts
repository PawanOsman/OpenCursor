/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { ComputerError, type ComputerButton, type ComputerPoint, type ComputerWindowInfo } from "@opencursor/core/agent/computer/types";
import { winKey } from "../keys";
import type { DriverState, PlatformDriver } from "../platform";
import { runProcess, type RunFn } from "../proc";

// macOS driver, best effort: input and window operations go through `osascript -l JavaScript` (JXA with the
// CoreGraphics ObjC bridge and System Events). One short process per operation, bounded output and a hard
// timeout. Needs the Accessibility permission (input) and Screen Recording (screenshots, handled in capture).
// It cannot be exercised on the Windows development machine; the script builders are unit tested.

const num = (n: number): number => (Number.isFinite(n) ? Math.round(n) : 0);
const FLAG: Record<string, number> = { shift: 0x20000, ctrl: 0x40000, alt: 0x80000 };
const MOD_CODE: Record<string, number> = { shift: 56, ctrl: 59, alt: 58 };

const MOUSE_PRELUDE = `ObjC.import('ApplicationServices');
function post(t,x,y,b,c){var e=$.CGEventCreateMouseEvent(null,t,{x:x,y:y},b);if(c)$.CGEventSetIntegerValueField(e,1,c);$.CGEventPost(0,e);}
function pos(){var e=$.CGEventCreate(null);var p=$.CGEventGetLocation(e);return {x:p.x,y:p.y};}
`;
const DOWN: Record<ComputerButton, [number, number]> = { left: [1, 0], right: [3, 1], middle: [25, 2] };
const UP: Record<ComputerButton, number> = { left: 2, right: 4, middle: 26 };
const DRAG: Record<ComputerButton, number> = { left: 6, right: 7, middle: 27 };

export const jxa = {
  cursor: () => `${MOUSE_PRELUDE}var p=pos();JSON.stringify({x:Math.round(p.x),y:Math.round(p.y)});`,
  move: (x: number, y: number) => `${MOUSE_PRELUDE}post(5,${num(x)},${num(y)},0,0);`,
  button: (b: ComputerButton, act: "down" | "up" | "click", count: number) => {
    const [down, id] = DOWN[b];
    const body = act === "down" ? `post(${down},p.x,p.y,${id},1);`
      : act === "up" ? `post(${UP[b]},p.x,p.y,${id},1);`
        : `for(var i=1;i<=${Math.max(1, Math.min(3, count))};i++){post(${down},p.x,p.y,${id},i);post(${UP[b]},p.x,p.y,${id},i);delay(0.04);}`;
    return `${MOUSE_PRELUDE}var p=pos();${body}`;
  },
  drag: (from: ComputerPoint, to: ComputerPoint, b: ComputerButton, ms: number) => {
    const [down, id] = DOWN[b];
    const steps = Math.max(2, Math.round(ms / 20));
    return `${MOUSE_PRELUDE}post(5,${num(from.x)},${num(from.y)},0,0);delay(0.05);post(${down},${num(from.x)},${num(from.y)},${id},1);
for(var i=1;i<=${steps};i++){post(${DRAG[b]},${num(from.x)}+(${num(to.x - from.x)})*i/${steps},${num(from.y)}+(${num(to.y - from.y)})*i/${steps},${id},1);delay(0.02);}
post(${UP[b]},${num(to.x)},${num(to.y)},${id},1);`;
  },
  // CoreGraphics wheel: positive = up. Ours: positive dy = down.
  wheel: (dx: number, dy: number) => `ObjC.import('ApplicationServices');var e=$.CGEventCreateScrollWheelEvent(null,1,2,${-num(dy)},${-num(dx)});$.CGEventPost(0,e);`,
  type: (text: string) => `Application('System Events').keystroke(${JSON.stringify(text)});`,
  keys: (act: "press" | "down" | "up", keys: string[]) => {
    const mods = keys.filter(k => k in FLAG);
    const plain = keys.filter(k => !(k in FLAG));
    const flags = mods.reduce((sum, m) => sum | FLAG[m], 0);
    const ev = (code: number, down: boolean, withFlags: boolean) => `(function(){var e=$.CGEventCreateKeyboardEvent(null,${code},${down});${withFlags ? `$.CGEventSetFlags(e,${flags});` : ""}$.CGEventPost(0,e);})();`;
    const code = (k: string): number => { const c = winKey(k).mac; if (c < 0) throw new ComputerError("UNSUPPORTED", `The "${k}" key is not available on macOS.`); return c; };
    let body = "";
    if (act !== "up") for (const m of mods) body += ev(MOD_CODE[m], true, false);
    if (act === "press") for (const k of plain) body += ev(code(k), true, true) + ev(code(k), false, true);
    else if (act === "down") for (const k of plain) body += ev(code(k), true, true);
    else for (const k of [...plain].reverse()) body += ev(code(k), false, true);
    if (act !== "down") for (const m of [...mods].reverse()) body += ev(MOD_CODE[m], false, false);
    return `ObjC.import('ApplicationServices');${body}`;
  },
  windows: () => `var se=Application('System Events');var out=[];
se.processes.whose({visible:true})().forEach(function(p){try{var ws=p.windows();var fm=p.frontmost();ws.forEach(function(w,i){try{var a=w.position(),s=w.size();var mn=false;try{mn=w.attributes.byName('AXMinimized').value();}catch(e){}
out.push({id:p.unixId()+':'+i,pid:p.unixId(),app:p.name().toLowerCase(),title:String(w.name()||''),x:a[0],y:a[1],w:s[0],h:s[1],focused:fm&&i===0,minimized:mn});}catch(e){}});}catch(e){}});
JSON.stringify(out);`,
  focus: (pid: number, index: number) => `var se=Application('System Events');var p=se.processes.whose({unixId:${num(pid)}})[0];p.frontmost=true;try{p.windows[${num(index)}].actions.byName('AXRaise').perform();}catch(e){}'ok';`,
};

interface MacWindow { id: string; pid: number; app: string; title: string; x: number; y: number; w: number; h: number; focused: boolean; minimized: boolean }

export class MacDriver implements PlatformDriver {
  readonly name = "macOS (osascript / CoreGraphics)";
  private state?: DriverState;

  constructor(private readonly run: RunFn = runProcess, private readonly accessibility: () => boolean = () => true) {}

  private async script(code: string, timeoutMs = 5000): Promise<string> {
    const result = await this.run("osascript", ["-l", "JavaScript", "-e", code], { timeoutMs, maxBytes: 512 * 1024 });
    if (result.timedOut) throw new ComputerError("TIMEOUT", "osascript timed out.");
    if (result.error) throw new ComputerError("DRIVER", `osascript is not available: ${result.error}`);
    if (result.code !== 0) {
      const text = result.stderr.trim();
      if (/not allowed|assistive|accessib|1743|1002/i.test(text)) throw new ComputerError("PERMISSION", "macOS blocked the input: grant OpenCursor the Accessibility permission in System Settings > Privacy & Security > Accessibility.");
      throw new ComputerError("DRIVER", `osascript failed: ${text.slice(0, 300)}`);
    }
    return result.stdout.trim();
  }

  async start(): Promise<DriverState> {
    try {
      await this.script("'ok'", 4000);
      const trusted = this.accessibility();
      this.state = { ready: trusted, elevated: false, sessionType: "quartz", detail: trusted ? "best effort (osascript)" : "Accessibility permission missing" };
    } catch (error) {
      this.state = { ready: false, elevated: false, sessionType: "quartz", detail: error instanceof Error ? error.message : String(error) };
    }
    return this.state;
  }

  async cursor(): Promise<ComputerPoint> {
    const p = JSON.parse(await this.script(jxa.cursor())) as ComputerPoint;
    return { x: Number(p.x), y: Number(p.y) };
  }
  async glide(to: ComputerPoint): Promise<void> { await this.script(jxa.move(to.x, to.y)); }
  async button(button: ComputerButton, act: "down" | "up" | "click", count = 1): Promise<void> { await this.script(jxa.button(button, act, count)); }
  async drag(from: ComputerPoint, to: ComputerPoint, button: ComputerButton, ms: number): Promise<void> { await this.script(jxa.drag(from, to, button, ms), 8000 + ms); }
  async wheel(dx: number, dy: number): Promise<void> { await this.script(jxa.wheel(dx, dy)); }
  async type(text: string): Promise<void> { await this.script(jxa.type(text), 5000 + text.length * 5); }
  async keys(act: "press" | "down" | "up", keys: string[]): Promise<void> { await this.script(jxa.keys(act, keys)); }
  async releaseAll(): Promise<void> { /* every operation above is self-contained; nothing stays held between processes except an explicit down */ }
  abort(): void { /* one process per operation: nothing to interrupt */ }

  private async list(): Promise<ComputerWindowInfo[]> {
    const raw = JSON.parse(await this.script(jxa.windows(), 8000) || "[]") as MacWindow[];
    return raw.map(w => ({
      id: w.id, pid: w.pid, app: w.app, title: w.title.slice(0, 300),
      bounds: { x: w.x, y: w.y, width: w.w, height: w.h }, focused: w.focused, minimized: w.minimized,
    })).sort((a, b) => Number(b.focused) - Number(a.focused));
  }
  windows(): Promise<ComputerWindowInfo[]> { return this.list(); }
  async windowAt(point: ComputerPoint): Promise<ComputerWindowInfo | undefined> {
    return (await this.list()).find(w => !w.minimized && point.x >= w.bounds.x && point.y >= w.bounds.y && point.x < w.bounds.x + w.bounds.width && point.y < w.bounds.y + w.bounds.height);
  }
  async foreground(): Promise<ComputerWindowInfo | undefined> { return (await this.list()).find(w => w.focused); }
  async focus(id: string): Promise<boolean> {
    const match = /^(\d{1,9}):(\d{1,4})$/.exec(id);
    if (!match) throw new ComputerError("BAD_ARGUMENT", "Invalid window id.");
    await this.script(jxa.focus(Number(match[1]), Number(match[2])), 4000);
    return (await this.foreground())?.pid === Number(match[1]);
  }

  /** The one installed application a typed name stands for (exact name, else a unique substring); throws NOT_FOUND when there is none or several. */
  private async pickApp(name: string): Promise<{ name: string; file: string }> {
    const wanted = name.trim().replace(/\.app$/i, "").toLowerCase();
    const dirs = ["/Applications", "/System/Applications", path.join(os.homedir(), "Applications"), "/Applications/Utilities", "/System/Applications/Utilities"];
    const found: { name: string; file: string }[] = [];
    for (const dir of dirs) {
      for (const entry of await fs.readdir(dir).catch(() => [] as string[])) {
        if (entry.toLowerCase().endsWith(".app")) found.push({ name: entry.slice(0, -4), file: path.join(dir, entry) });
      }
    }
    const exact = found.find(a => a.name.toLowerCase() === wanted);
    const partial = found.filter(a => a.name.toLowerCase().includes(wanted));
    const hit = exact ?? (partial.length === 1 ? partial[0] : undefined);
    if (!hit) throw new ComputerError("NOT_FOUND", partial.length ? `"${name}" matches several applications: ${partial.slice(0, 6).map(a => a.name).join(", ")}.` : `No installed application named "${name}" was found.`);
    return hit;
  }

  /** Resolves a typed name to the application launch() would open, without opening it: the host judges this name against the protected lists. */
  async resolveApp(name: string): Promise<string> { return (await this.pickApp(name)).name; }

  async launch(name: string): Promise<string> {
    const hit = await this.pickApp(name);
    const result = await this.run("open", [hit.file], { timeoutMs: 6000 });
    if (result.code !== 0) throw new ComputerError("DRIVER", `Could not open ${hit.name}: ${result.stderr.slice(0, 200)}`);
    return hit.name;
  }

  async focusedPassword(): Promise<boolean> { return false; }
  async secureDesktop(): Promise<boolean> { return false; }
  async dispose(): Promise<void> { /* nothing persistent */ }
}
