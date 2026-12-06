/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

export interface ShortcutApi {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

/**
 * The global emergency-stop shortcut. Registered only while an agent run controls the computer, so the key
 * combination stays free for other applications the rest of the time.
 */
export class KillSwitch {
  private armed?: string;

  constructor(private readonly api: ShortcutApi) {}

  get registered(): boolean { return this.armed !== undefined; }
  get accelerator(): string | undefined { return this.armed; }

  /** Returns false when the OS refused the shortcut (taken by another app or invalid). */
  arm(accelerator: string, onTrigger: () => void): boolean {
    if (this.armed === accelerator) return true;
    this.disarm();
    try {
      if (!this.api.register(accelerator, onTrigger)) return false;
      this.armed = accelerator;
      return true;
    } catch { return false; }
  }

  /** Whether the OS would accept the shortcut right now (registers and immediately releases it when idle). */
  probe(accelerator: string): boolean {
    if (this.armed === accelerator) return true;
    try {
      if (!this.api.register(accelerator, () => undefined)) return false;
      this.api.unregister(accelerator);
      return true;
    } catch { return false; }
  }

  disarm(): void {
    if (!this.armed) return;
    const accelerator = this.armed;
    this.armed = undefined;
    try { this.api.unregister(accelerator); } catch { /* shutting down */ }
  }
}
