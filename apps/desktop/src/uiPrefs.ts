/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// UI preferences shared by the desktop window and the browser view (`ui-prefs.json` in the app data folder). A page's own
// localStorage is separate per origin, so the window and the browser would otherwise each remember their own sorting,
// grouping, pane layout and so on.
import * as fs from "node:fs/promises";
import { UI_PREF_LIMITS, UI_PREF_NAME } from "@opencursor/ui/shared/desktopApi";
import { writeFileDurable } from "./diskMemento";
import { fail, handle, str, type IpcHost } from "./ipcCommon";

const WRITE_DELAY_MS = 200;

export class UiPrefsStore {
  private values: Record<string, unknown> = {};
  private timer: ReturnType<typeof setTimeout> | undefined;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, "utf8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [name, value] of Object.entries(parsed)) if (UI_PREF_NAME.test(name) && value !== null && value !== undefined) this.values[name] = value;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      // Damaged file: keep it aside and start empty (never delete what the user may want to recover).
      await fs.rename(this.file, `${this.file}.corrupt-${Date.now()}`).catch(() => undefined);
    }
  }

  all(): Record<string, unknown> { return { ...this.values }; }

  set(name: string, value: unknown): void {
    if (!UI_PREF_NAME.test(name)) fail("BAD_ARGUMENT", "Invalid preference name");
    if (value === null || value === undefined) delete this.values[name];
    else {
      const json = JSON.stringify(value);
      if (json === undefined || Buffer.byteLength(json) > UI_PREF_LIMITS.valueBytes) fail("BAD_ARGUMENT", "Preference value is too large");
      if (!(name in this.values) && Object.keys(this.values).length >= UI_PREF_LIMITS.names) fail("LIMIT", "Too many preferences");
      this.values[name] = JSON.parse(json);
      if (Buffer.byteLength(JSON.stringify(this.values)) > UI_PREF_LIMITS.totalBytes) { delete this.values[name]; fail("LIMIT", "Preferences are too large"); }
    }
    this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, WRITE_DELAY_MS);
  }

  /** Writes now (shutdown). */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const text = JSON.stringify(this.values);
    this.writing = this.writing.then(() => writeFileDurable(this.file, text)).catch(error => { console.warn("Could not save the UI preferences", error); });
    return this.writing;
  }
}

export function registerPrefsApi(host: IpcHost, store: UiPrefsStore): void {
  handle(host, "desktop:prefs:all", () => store.all());
  handle(host, "desktop:prefs:set", (_event, name, value) => { store.set(str(name, "name", UI_PREF_LIMITS.nameChars), value); });
}
