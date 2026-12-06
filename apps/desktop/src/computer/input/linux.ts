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

// Linux driver, best effort: X11 only, through xdotool (input), wmctrl (window list) and xprop (stacking order).
// Wayland sessions and machines without xdotool report "unavailable" and every call throws UNSUPPORTED.

const BUTTON: Record<ComputerButton, string> = { left: "1", middle: "2", right: "3" };

export const xdo = {
  move: (p: ComputerPoint) => ["mousemove", "--sync", String(Math.round(p.x)), String(Math.round(p.y))],
  button: (b: ComputerButton, act: "down" | "up" | "click", count: number) =>
    act === "down" ? ["mousedown", BUTTON[b]] : act === "up" ? ["mouseup", BUTTON[b]] : ["click", "--repeat", String(count), "--delay", "40", BUTTON[b]],
  wheel: (dx: number, dy: number): string[][] => {
    const out: string[][] = [];
    if (dy) out.push(["click", "--repeat", String(Math.abs(dy)), "--delay", "20", dy > 0 ? "5" : "4"]);
    if (dx) out.push(["click", "--repeat", String(Math.abs(dx)), "--delay", "20", dx > 0 ? "7" : "6"]);
    return out;
  },
  type: (text: string, delayMs: number) => ["type", "--clearmodifiers", "--delay", String(Math.max(1, delayMs || 1)), "--", text],
  keys: (act: "press" | "down" | "up", keys: string[]) => {
    const chord = keys.map(k => winKey(k).xk);
    return act === "press" ? ["key", "--clearmodifiers", chord.join("+")] : [act === "down" ? "keydown" : "keyup", ...chord];
  },
};

export interface WmctrlRow { id: string; pid: number; x: number; y: number; w: number; h: number; title: string }

/** `wmctrl -lGp` rows: id desktop pid x y w h host title... */
export function parseWmctrl(stdout: string): WmctrlRow[] {
  const rows: WmctrlRow[] = [];
  for (const line of stdout.split("\n")) {
    const m = /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s+\S+\s*(.*)$/i.exec(line);
    if (m && m[2] !== "-1") rows.push({ id: m[1].toLowerCase(), pid: Number(m[3]), x: Number(m[4]), y: Number(m[5]), w: Number(m[6]), h: Number(m[7]), title: m[8] });
  }
  return rows;
}

export function parseStacking(stdout: string): string[] {
  return [...stdout.matchAll(/0x[0-9a-f]+/gi)].map(m => m[0].toLowerCase()).reverse();
}

export function parseDesktopEntries(files: { file: string; text: string }[]): { name: string; id: string }[] {
  const out: { name: string; id: string }[] = [];
  for (const { file, text } of files) {
    const section = text.split(/\n\[/)[0];
    if (/^NoDisplay=true/m.test(section) || /^Hidden=true/m.test(section) || !/^Type=Application/m.test(section)) continue;
    const name = /^Name=(.+)$/m.exec(section)?.[1]?.trim();
    if (name) out.push({ name, id: file.replace(/\.desktop$/, "") });
  }
  return out;
}

export interface LinuxEnv { sessionType: string; display: string }

export class LinuxDriver implements PlatformDriver {
  readonly name = "Linux (xdotool, X11)";
  private state?: DriverState;
  private unavailable?: string;

  constructor(
    private readonly run: RunFn = runProcess,
    private readonly env: LinuxEnv = { sessionType: process.env.XDG_SESSION_TYPE ?? "", display: process.env.DISPLAY ?? "" },
  ) {}

  async start(): Promise<DriverState> {
    const wayland = this.env.sessionType === "wayland";
    if (wayland) this.unavailable = "Wayland sessions are not supported: log in to an X11 session.";
    else if (!this.env.display) this.unavailable = "No X11 display (DISPLAY is not set).";
    else {
      const probe = await this.run("xdotool", ["version"], { timeoutMs: 3000 });
      if (probe.error || probe.code !== 0) this.unavailable = "Install xdotool (for example: sudo apt install xdotool wmctrl).";
      else this.unavailable = undefined;
    }
    this.state = { ready: !this.unavailable, elevated: typeof process.getuid === "function" && process.getuid() === 0, sessionType: wayland ? "wayland" : "x11", detail: this.unavailable ?? "best effort (xdotool)" };
    return this.state;
  }

  private async xdotool(args: string[], timeoutMs = 5000): Promise<string> {
    if (!this.state) await this.start();
    if (this.unavailable) throw new ComputerError("UNSUPPORTED", this.unavailable);
    const r = await this.run("xdotool", args, { timeoutMs });
    if (r.timedOut) throw new ComputerError("TIMEOUT", "xdotool timed out.");
    if (r.code !== 0) throw new ComputerError("DRIVER", `xdotool failed: ${(r.stderr || r.error || "").slice(0, 200)}`);
    return r.stdout;
  }

  async cursor(): Promise<ComputerPoint> {
    const out = await this.xdotool(["getmouselocation", "--shell"]);
    return { x: Number(/X=(-?\d+)/.exec(out)?.[1] ?? 0), y: Number(/Y=(-?\d+)/.exec(out)?.[1] ?? 0) };
  }
  async glide(to: ComputerPoint): Promise<void> { await this.xdotool(xdo.move(to)); }
  async button(button: ComputerButton, act: "down" | "up" | "click", count = 1): Promise<void> { await this.xdotool(xdo.button(button, act, count)); }
  async drag(from: ComputerPoint, to: ComputerPoint, button: ComputerButton, ms: number): Promise<void> {
    await this.xdotool(xdo.move(from));
    await this.xdotool(xdo.button(button, "down", 1));
    try {
      const steps = Math.max(2, Math.min(100, Math.round(ms / 25)));
      for (let i = 1; i <= steps; i++) await this.xdotool(xdo.move({ x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps }));
    } finally { await this.xdotool(xdo.button(button, "up", 1)).catch(() => undefined); }
  }
  async wheel(dx: number, dy: number): Promise<void> { for (const args of xdo.wheel(dx, dy)) await this.xdotool(args); }
  async type(text: string, delayMs: number): Promise<void> { await this.xdotool(xdo.type(text, delayMs), 5000 + text.length * (delayMs + 12)); }
  async keys(act: "press" | "down" | "up", keys: string[]): Promise<void> { await this.xdotool(xdo.keys(act, keys)); }
  async releaseAll(): Promise<void> {
    if (!this.state || this.unavailable) return;
    for (const b of ["1", "2", "3"]) await this.run("xdotool", ["mouseup", b], { timeoutMs: 2000 });
    await this.run("xdotool", ["keyup", "ctrl", "shift", "alt", "super"], { timeoutMs: 2000 });
  }
  abort(): void { /* operations are short processes */ }

  async windows(): Promise<ComputerWindowInfo[]> {
    if (!this.state) await this.start();
    if (this.unavailable) throw new ComputerError("UNSUPPORTED", this.unavailable);
    const [list, stacking, active] = await Promise.all([
      this.run("wmctrl", ["-lGp"], { timeoutMs: 4000 }),
      this.run("xprop", ["-root", "_NET_CLIENT_LIST_STACKING"], { timeoutMs: 3000 }),
      this.run("xdotool", ["getwindowfocus"], { timeoutMs: 3000 }),
    ]);
    if (list.error || list.code !== 0) throw new ComputerError("UNSUPPORTED", "Install wmctrl to list windows (for example: sudo apt install wmctrl).");
    const order = parseStacking(stacking.stdout);
    const focusId = active.code === 0 && /^\d+$/.test(active.stdout.trim()) ? `0x${Number(active.stdout.trim()).toString(16)}` : "";
    const rows = parseWmctrl(list.stdout).sort((a, b) => {
      const ia = order.indexOf(a.id), ib = order.indexOf(b.id);
      return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
    });
    const result: ComputerWindowInfo[] = [];
    for (const row of rows.slice(0, 100)) {
      const comm = (await fs.readFile(`/proc/${row.pid}/comm`, "utf8").catch(() => "")).trim().toLowerCase();
      result.push({
        id: row.id, pid: row.pid, app: comm, title: row.title.slice(0, 300), bounds: { x: row.x, y: row.y, width: row.w, height: row.h },
        focused: row.id === focusId || (focusId !== "" && parseInt(row.id, 16) === parseInt(focusId, 16)), minimized: false,
      });
    }
    return result;
  }
  async windowAt(point: ComputerPoint): Promise<ComputerWindowInfo | undefined> {
    return (await this.windows()).find(w => point.x >= w.bounds.x && point.y >= w.bounds.y && point.x < w.bounds.x + w.bounds.width && point.y < w.bounds.y + w.bounds.height);
  }
  async foreground(): Promise<ComputerWindowInfo | undefined> { return (await this.windows()).find(w => w.focused); }
  async focus(id: string): Promise<boolean> {
    if (!/^0x[0-9a-f]{1,10}$/i.test(id)) throw new ComputerError("BAD_ARGUMENT", "Invalid window id.");
    await this.xdotool(["windowactivate", String(parseInt(id, 16))], 4000);
    return (await this.foreground())?.id === id.toLowerCase();
  }

  /** The one installed application a typed name stands for (exact name, else a unique substring); throws NOT_FOUND when there is none or several. */
  private async pickApp(name: string): Promise<{ id: string; name: string }> {
    if (!this.state) await this.start();
    if (this.unavailable) throw new ComputerError("UNSUPPORTED", this.unavailable);
    const dirs = ["/usr/share/applications", "/usr/local/share/applications", path.join(os.homedir(), ".local/share/applications"), "/var/lib/flatpak/exports/share/applications", "/var/lib/snapd/desktop/applications"];
    const files: { file: string; text: string }[] = [];
    for (const dir of dirs) {
      for (const entry of await fs.readdir(dir).catch(() => [] as string[])) {
        if (entry.endsWith(".desktop")) files.push({ file: entry, text: await fs.readFile(path.join(dir, entry), "utf8").catch(() => "") });
      }
    }
    const apps = parseDesktopEntries(files);
    const wanted = name.trim().toLowerCase();
    const exact = apps.filter(a => a.name.toLowerCase() === wanted);
    const partial = apps.filter(a => a.name.toLowerCase().includes(wanted));
    const hit = exact[0] ?? (partial.length === 1 ? partial[0] : undefined);
    if (!hit) throw new ComputerError("NOT_FOUND", partial.length ? `"${name}" matches several applications: ${partial.slice(0, 6).map(a => a.name).join(", ")}.` : `No installed application named "${name}" was found.`);
    return hit;
  }

  /** Resolves a typed name to the application launch() would start, without starting it: the host judges this name against the protected lists. */
  async resolveApp(name: string): Promise<string> { return (await this.pickApp(name)).name; }

  async launch(name: string): Promise<string> {
    const hit = await this.pickApp(name);
    const r = await this.run("gtk-launch", [hit.id], { timeoutMs: 6000 });
    if (r.code !== 0) throw new ComputerError("DRIVER", `Could not launch ${hit.name}: ${(r.stderr || r.error || "gtk-launch failed").slice(0, 200)}`);
    return hit.name;
  }

  async focusedPassword(): Promise<boolean> { return false; }
  async secureDesktop(): Promise<boolean> { return false; }
  async dispose(): Promise<void> { /* nothing persistent */ }
}
