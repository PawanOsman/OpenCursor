/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

let failDecrypt = false;
vi.mock("electron", () => ({
  ipcMain: { handle() {}, on() {} }, app: { getAppPath: () => "", getLocale: () => "en" }, clipboard: {}, shell: {}, dialog: {}, BrowserWindow: class {}, Menu: {},
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "dpapi",
    encryptString: (value: string) => Buffer.from(`enc:${value}`),
    decryptString: (buffer: Buffer) => {
      if (failDecrypt) throw new Error("Error while decrypting the ciphertext provided to safeStorage.decryptString.");
      return buffer.toString().replace(/^enc:/, "");
    },
  },
}));

import { createDesktopContext } from "./context";

const dirs: string[] = [];
afterEach(() => { failDecrypt = false; vi.restoreAllMocks(); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe("desktop secrets", () => {
  it("round-trips a stored secret", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-secrets-")); dirs.push(dir);
    const context = await createDesktopContext(dir, dir);
    await context.secrets.store("k", "v");
    expect(await context.secrets.get("k")).toBe("v");
  });

  it("treats a credential that cannot be decrypted (moved data folder) as not set and warns once", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-secrets-")); dirs.push(dir);
    const context = await createDesktopContext(dir, dir);
    await context.secrets.store("k", "v");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    failDecrypt = true;
    expect(await context.secrets.get("k")).toBeUndefined();
    expect(await context.secrets.get("k")).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(await context.secrets.get("missing")).toBeUndefined();
  });
});
