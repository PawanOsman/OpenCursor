/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Credentials (provider API keys, the web access token) normally go through the OS credential store. A server with no desktop
// session has none, so server mode encrypts them with a key kept in a 0600 file beside the data. That keeps them out of backups and
// accidental copies of secrets.json; it does not protect against someone who can read this user's files.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export interface SecretCipher {
  encrypt(value: string): string;
  decrypt(stored: string): string;
}

const PREFIX = "v1:";

/** AES-256-GCM with a random nonce; the result is "v1:" + base64(nonce | tag | ciphertext). */
export function cipherFromKey(key: Buffer): SecretCipher {
  if (key.length !== 32) throw new Error("The secret key must be 32 bytes.");
  return {
    encrypt(value) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return PREFIX + Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64");
    },
    decrypt(stored) {
      if (!stored.startsWith(PREFIX)) throw new Error("Unknown credential format.");
      const data = Buffer.from(stored.slice(PREFIX.length), "base64");
      if (data.length < 28) throw new Error("Credential record is too short.");
      const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
    },
  };
}

/** Reads the key file, or creates it (mode 0600) the first time. */
export function fileCipher(keyFile: string): SecretCipher {
  let key: Buffer | undefined;
  try { key = Buffer.from(fs.readFileSync(keyFile, "utf8").trim(), "base64"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (!key || key.length !== 32) {
    key = randomBytes(32);
    fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(keyFile, key.toString("base64"), { mode: 0o600 });
  }
  return cipherFromKey(key);
}
