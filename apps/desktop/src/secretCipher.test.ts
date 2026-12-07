/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cipherFromKey, fileCipher } from "./secretCipher";

describe("credential cipher for server mode", () => {
  it("round-trips a value and never stores it readable", () => {
    const cipher = cipherFromKey(randomBytes(32));
    const stored = cipher.encrypt("sk-secret-value");
    expect(stored).not.toContain("sk-secret-value");
    expect(cipher.decrypt(stored)).toBe("sk-secret-value");
    expect(cipher.encrypt("sk-secret-value")).not.toBe(stored);
  });

  it("refuses a record made with another key or altered afterwards", () => {
    const stored = cipherFromKey(randomBytes(32)).encrypt("x");
    expect(() => cipherFromKey(randomBytes(32)).decrypt(stored)).toThrow();
    const key = randomBytes(32);
    const own = cipherFromKey(key).encrypt("x");
    const bytes = Buffer.from(own.slice(3), "base64"); bytes[bytes.length - 1] ^= 1;
    expect(() => cipherFromKey(key).decrypt(`v1:${bytes.toString("base64")}`)).toThrow();
  });

  it("creates the key file once and reuses it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-cipher-"));
    try {
      const file = path.join(dir, "nested", "secret.key");
      const stored = fileCipher(file).encrypt("keep me");
      expect(fileCipher(file).decrypt(stored)).toBe("keep me");
      if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
