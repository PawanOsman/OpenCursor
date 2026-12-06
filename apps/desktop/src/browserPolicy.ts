/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Electron-free URL policy of the browser pane.
import { DESKTOP_LIMITS, normalizeBrowserUrl } from "@opencursor/ui/shared/desktopApi";

const BLOCKED_SCHEMES = new Set(["javascript", "data", "file", "blob", "about", "chrome", "devtools", "view-source", "vbscript", "mailto", "tel", "ftp", "ws", "wss", "chrome-extension", "chrome-untrusted", "intent", "filesystem"]);

/** What a user typed or a renderer sent -> a navigable http(s) URL, or null. */
export function parseUserUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > DESKTOP_LIMITS.browserUrlChars) return null;
  const value = raw.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1]?.toLowerCase();
  if (scheme && BLOCKED_SCHEMES.has(scheme)) return null;
  return normalizeBrowserUrl(value);
}

/** Strict check of a concrete URL a page or redirect wants to load: http(s) only, no credentials. */
export function isAllowedUrl(url: string, subframe = false): boolean {
  if (subframe && (url === "about:blank" || url === "about:srcdoc")) return true;
  if (url.length > DESKTOP_LIMITS.browserUrlChars) return false;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.username && !parsed.password;
  } catch { return false; }
}

export const SERVER_PORTS = [3000, 3001, 4200, 4321, 5000, 5173, 5174, 5180, 8000, 8080, 8888] as const;

/** Removes the Electron and application tokens so sites see a plain Chrome. */
export function cleanUserAgent(userAgent: string): string {
  return userAgent.split(" ").filter(token => !/^Electron\//i.test(token) && !/opencursor/i.test(token)).join(" ");
}

export function clampRect(value: unknown): { x: number; y: number; width: number; height: number } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const r = value as Record<string, unknown>;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? Math.max(-20000, Math.min(20000, v)) : undefined;
  const x = num(r.x), y = num(r.y), width = num(r.width), height = num(r.height);
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
  return { x, y, width: Math.max(0, width), height: Math.max(0, height) };
}

/**
 * Lets a page open a new tab only shortly after a real click or key press inside it, and at most a few
 * times per period, so script cannot fill the tab bar or steal the visible tab.
 */
export class PopupGate {
  private lastInput = Number.NEGATIVE_INFINITY;
  private opened: number[] = [];
  constructor(private readonly activationMs = 1500, private readonly maxPerPeriod = 3, private readonly periodMs = 10_000) {}
  noteInput(now: number): void { this.lastInput = now; }
  allow(now: number): boolean {
    if (now - this.lastInput > this.activationMs) return false;
    this.opened = this.opened.filter(at => now - at < this.periodMs);
    if (this.opened.length >= this.maxPerPeriod) return false;
    this.opened.push(now);
    return true;
  }
}

export interface ShortcutInput { type: string; key: string; code?: string; control: boolean; meta: boolean; shift: boolean; alt: boolean; isAutoRepeat?: boolean }
/**
 * Application shortcuts that keep working while a page owns the keyboard: tab keys of the browser pane,
 * the dock toggles and window zoom. Keys pages commonly use for themselves (Ctrl+K, Ctrl+B, Ctrl+O...) stay with the page.
 */
export function isForwardedShortcut(input: ShortcutInput): boolean {
  if (input.type !== "keyDown" || input.isAutoRepeat) return false;
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  if (key === "F11") return !input.control && !input.meta && !input.alt;
  if (input.alt || input.control === input.meta) return false;
  const backquote = input.code === "Backquote" || key === "`";
  const backslash = input.code === "Backslash" || key === "\\" || key === "|";
  if (!input.shift) return backquote || backslash || ["t", "w", "Tab", "=", "+", "-", "0"].includes(key);
  return backslash || ["Tab", "d", "p", "f", "+"].includes(key);
}
