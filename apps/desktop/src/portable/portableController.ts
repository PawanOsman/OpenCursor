/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Portable data in the desktop app: prepare the key before Chromium starts, ask for the passphrase when locked, record a new
// folder's key, and answer Settings > Portable data.
import type { PortableKeysHost, PortableKeysOp, PortableKeysStatus } from "@opencursor/core/shared/portableKeysHost";
import type { DataRoot } from "../dataRoot";
import { windowsDpapi } from "./dpapi";
import { folderIo, PortableKeys, type Outcome } from "./portableKeys";

const ADOPT_POLL_MS = 5_000;
const ADOPT_TRIES = 36;

/** Portable data folder, or a custom one marked portable (OPENCURSOR_PORTABLE=1, as the smoke test runs it). */
export function isPortable(root: DataRoot | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  return !!root && (root.mode === "portable" || (root.mode === "custom" && env.OPENCURSOR_PORTABLE === "1"));
}

export class PortableController implements PortableKeysHost {
  readonly keys?: PortableKeys;
  readonly outcome: Outcome | "off";
  private adoptTimer?: ReturnType<typeof setInterval>;

  /** Before the app is ready. Never throws: a problem here must not stop the app from starting. */
  constructor(private readonly root: DataRoot | undefined, private readonly restart: () => void, platform: NodeJS.Platform = process.platform) {
    if (!isPortable(root) || platform !== "win32") { this.outcome = "off"; return; }
    try {
      this.keys = new PortableKeys(folderIo(root!.root, windowsDpapi));
      this.outcome = this.keys.prepare();
      if (this.outcome !== "ready") console.log(`Portable keys: ${this.outcome}`);
      if (this.outcome === "unrecoverable") console.warn("Portable keys: this data folder was made on another computer by an older version; keys saved there cannot be read here.");
    } catch (error) {
      console.warn(`Portable keys: ${(error as Error).message}`);
      this.outcome = "error";
    }
  }

  get locked(): boolean { return this.keys?.status().locked ?? false; }

  /** After the app is ready: a new folder's key appears once Chromium has made and saved it. */
  watchForNewKey(): void {
    if (!this.keys || (this.outcome !== "fresh" && this.outcome !== "unrecoverable")) return;
    let tries = 0;
    this.adoptTimer = setInterval(() => {
      let adopted = false;
      try { adopted = this.keys!.adopt(); } catch (error) { console.warn(`Portable keys: ${(error as Error).message}`); }
      if (adopted || ++tries >= ADOPT_TRIES) this.stop();
    }, ADOPT_POLL_MS);
    this.adoptTimer.unref?.();
  }
  stop(): void { if (this.adoptTimer) clearInterval(this.adoptTimer); this.adoptTimer = undefined; }

  /** "bound" (no key on the drive, tied to this Windows user) is reported as mode "none" plus bound: true until the shared status type has it. */
  status(): PortableKeysStatus & { bound?: boolean } {
    const portable = isPortable(this.root);
    const supported = !!this.keys;
    const s = this.keys?.status();
    return {
      portable, supported,
      mode: s?.mode === "plain" || s?.mode === "passphrase" ? s.mode : "none", bound: s?.mode === "bound" || undefined, locked: s?.locked ?? false, unrecoverable: this.outcome === "unrecoverable", computers: s?.computers ?? 0,
      dataFolder: portable ? this.root?.root : undefined,
    };
  }

  async rpc(op: PortableKeysOp, args: unknown): Promise<unknown> {
    const a = (args && typeof args === "object" ? args : {}) as { passphrase?: unknown; current?: unknown };
    const text = (value: unknown) => typeof value === "string" ? value : undefined;
    if (op === "status") return this.status();
    if (!this.keys) throw new Error(isPortable(this.root) ? "Carrying keys between computers works on Windows only." : "OpenCursor is not running from a portable data folder.");
    switch (op) {
      case "setPassphrase":
        if (this.locked) throw new Error("Unlock first.");
        this.keys.setPassphrase(text(a.passphrase) ?? "", text(a.current));
        return this.status();
      case "removePassphrase":
        if (this.locked) throw new Error("Unlock first.");
        this.keys.removePassphrase(text(a.current) ?? "");
        return this.status();
      case "unlock":
        if (this.keys.unlock(text(a.passphrase) ?? "")) {
          // Chromium reads its key only at startup. Let the reply reach the page first.
          setTimeout(this.restart, 600);
          return { ...this.status(), restarting: true };
        }
        return this.status();
      default:
        throw new Error(`Unknown portable data action: ${String(op)}`);
    }
  }
}
