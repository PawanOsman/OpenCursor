/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Persistent holder of BrowserSettings: <dir>/settings.json (atomic, debounced), startup.json mirror, secrets.bin (proxy password).
import * as fs from "node:fs";
import * as path from "node:path";
import { applyPatch, defaultBrowserSettings, normalizeBrowserSettings, startupSwitches, type BrowserSettings } from "./settings";

export interface SecretCodec { available(): boolean; encrypt(text: string): Buffer; decrypt(data: Buffer): string }

function writeAtomic(file: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export class BrowserSettingsStore {
  private current: BrowserSettings;
  private listeners = new Set<(next: BrowserSettings, previous: BrowserSettings) => void>();
  private timer: NodeJS.Timeout | undefined;
  private proxyPassword = "";
  /** True once encrypting or writing the secret failed: the password then lives in memory only. */
  private secretWriteFailed = false;

  constructor(private readonly dir: string, private readonly codec?: SecretCodec) {
    this.current = this.read();
    this.proxyPassword = this.readSecret();
    this.current = { ...this.current, proxy: { ...this.current.proxy, hasPassword: !!this.proxyPassword } };
  }

  private get file() { return path.join(this.dir, "settings.json"); }
  private get secretFile() { return path.join(this.dir, "secrets.bin"); }

  private read(): BrowserSettings {
    try { return normalizeBrowserSettings(JSON.parse(fs.readFileSync(this.file, "utf8"))); } catch { return defaultBrowserSettings(); }
  }
  private readSecret(): string {
    if (!this.codec?.available()) return "";
    try { return this.codec.decrypt(fs.readFileSync(this.secretFile)); } catch { return ""; }
  }

  get(): BrowserSettings { return this.current; }
  /** The proxy password lives only here (memory, and encrypted on disk when the OS can). */
  getProxyPassword(): string { return this.proxyPassword; }
  /** True when the password survives a restart. */
  secretsPersistent(): boolean { return !!this.codec?.available() && !this.secretWriteFailed; }

  onChange(listener: (next: BrowserSettings, previous: BrowserSettings) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  update(patch: unknown, secrets?: { proxyPassword?: string }): BrowserSettings {
    if (secrets && typeof secrets.proxyPassword === "string") this.setPassword(secrets.proxyPassword.slice(0, 500));
    const previous = this.current;
    let next = applyPatch(previous, patch);
    next = { ...next, proxy: { ...next.proxy, hasPassword: !!this.proxyPassword } };
    this.replace(next, previous);
    return this.current;
  }

  /** Replaces everything (import / reset). */
  replaceAll(raw: unknown): BrowserSettings {
    const previous = this.current;
    const next = normalizeBrowserSettings(raw);
    this.replace({ ...next, proxy: { ...next.proxy, hasPassword: !!this.proxyPassword } }, previous);
    return this.current;
  }

  private setPassword(value: string): void {
    this.proxyPassword = value;
    this.secretWriteFailed = false;
    if (!this.codec?.available()) return;
    try {
      if (value) writeAtomic(this.secretFile, this.codec.encrypt(value));
      else fs.rmSync(this.secretFile, { force: true });
    } catch {
      // Keep it in memory only, and never leave an older (different) secret behind.
      this.secretWriteFailed = true;
      try { fs.rmSync(this.secretFile, { force: true }); } catch { /* nothing to remove */ }
    }
  }

  private replace(next: BrowserSettings, previous: BrowserSettings): void {
    this.current = next;
    this.schedule();
    for (const listener of [...this.listeners]) { try { listener(next, previous); } catch (error) { console.warn("browser settings listener failed", error); } }
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
    this.timer.unref?.();
  }

  /** Writes now (also on quit). */
  flush(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    try {
      writeAtomic(this.file, JSON.stringify(this.current, null, 2));
      writeAtomic(path.join(this.dir, "startup.json"), JSON.stringify(startupSwitches(this.current)));
    } catch (error) { console.warn("could not save browser settings", error); }
  }
}

/** Read by main.ts before app.whenReady(). Never throws. */
export function readStartupSwitches(dir: string): ReturnType<typeof startupSwitches> | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "startup.json"), "utf8")) as Record<string, unknown>;
    return {
      hostResolverRules: typeof raw.hostResolverRules === "string" ? raw.hostResolverRules.slice(0, 20_000) : "",
      diskCacheSizeBytes: typeof raw.diskCacheSizeBytes === "number" && raw.diskCacheSizeBytes >= 0 ? Math.floor(raw.diskCacheSizeBytes) : 0,
      webrtcPolicy: typeof raw.webrtcPolicy === "string" ? raw.webrtcPolicy : "default",
    };
  } catch { return undefined; }
}
