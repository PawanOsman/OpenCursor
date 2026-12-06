/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Portable mode: API keys, OAuth and MCP tokens, the remote-access token and the in-app browser's sign-ins must work on any PC
// the data folder is carried to.
//
// All of them are encrypted with Chromium's one AES key ("v10" values in secrets.json, cookies, ...). Chromium keeps that key in
// <data>/Local State wrapped with Windows DPAPI, which only the same Windows user on the same PC can unwrap, so on another PC
// everything reads back as "not set". By default the folder is "bound": the key stays wrapped for this Windows user only and no
// raw key is ever written to the drive. Choosing a passphrase seals the key in <data>/portable-keys.json (scrypt + AES-GCM) so the
// folder can move between PCs; before Chromium starts a wrap for *this* PC is put into Local State, and each PC's wrap is kept so
// a passphrase is asked once per PC. A lost drive alone reveals nothing. Folders from older versions may hold a "plain" key:
// they stay readable and are upgraded (and the plain file overwritten) the moment a passphrase is set.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Dpapi } from "./dpapi";

export const KEYS_FILE = "portable-keys.json";
export const LOCAL_STATE = "Local State";
const DPAPI_PREFIX = Buffer.from("DPAPI");
const AAD = Buffer.from("opencursor-portable-key-v1");
const MAX_WRAPS = 16;
export const MIN_PASSPHRASE = 8;

export interface ScryptParams { N: number; r: number; p: number }
const SCRYPT: ScryptParams = { N: 1 << 17, r: 8, p: 1 };

interface Sealed extends ScryptParams { salt: string; iv: string; tag: string; data: string }
export interface KeysFile {
  v: 1;
  /** Identifies the key without revealing it (lets a wrap be checked without the passphrase). */
  keyId: string;
  mode: "plain" | "passphrase" | "bound";
  /** bound: no key is stored; only the Windows user that made the folder can unwrap it (set a passphrase to carry it elsewhere). */
  /** plain (legacy, never written any more): the raw key (base64). Anyone with the folder can read it. */
  key?: string;
  /** passphrase: the key sealed with a passphrase-derived key (scrypt + AES-256-GCM). */
  sealed?: Sealed;
  /** Per PC (machine + Windows user): the DPAPI wrap last installed there. Only that user on that PC can unwrap it. */
  wraps: Record<string, string>;
}

/**
 * ready: Local State holds a key this PC can use (or nothing to do).
 * locked: a passphrase is needed before keys and sign-ins work on this PC.
 * fresh: no key yet (new data folder); Chromium makes one and adopt() records it.
 * unrecoverable: a key from another PC that was never recorded here (data folder from an older version).
 * error: Windows data protection failed.
 */
export type Outcome = "ready" | "locked" | "fresh" | "unrecoverable" | "error";

export interface PortableIo {
  read(name: string): string | undefined;
  write(name: string, text: string): void;
  /** Overwrite a file's bytes in place before it is replaced (best effort), so a retired plain key does not linger on the drive. */
  scrub?(name: string): void;
  dpapi: Dpapi;
  /** Stable per machine + user. */
  machine: string;
  /** Test hook: cheaper key derivation. */
  scrypt?: ScryptParams;
}

export interface PortableKeysStatus {
  mode: "plain" | "passphrase" | "bound" | "none";
  locked: boolean;
  outcome: Outcome;
  /** PCs this data folder has been unlocked on. */
  computers: number;
}

const keyIdOf = (key: Buffer) => crypto.createHash("sha256").update("opencursor-portable-key-id\0").update(key).digest("hex").slice(0, 32);

export function machineId(): string {
  let user = "";
  try { user = os.userInfo().username; } catch { /* no account info */ }
  return crypto.createHash("sha256").update(`${os.hostname()}\0${user}\0${os.homedir()}`).digest("hex").slice(0, 24);
}

export class WrongPassphraseError extends Error {
  constructor() { super("That passphrase is not right."); this.name = "WrongPassphraseError"; }
}

export class PortableKeys {
  private outcome: Outcome = "fresh";
  constructor(private readonly io: PortableIo) {}

  // ---- files

  private load(): KeysFile | undefined {
    const text = this.io.read(KEYS_FILE);
    if (text === undefined) return undefined;
    const parsed = JSON.parse(text) as KeysFile;
    if (parsed?.v !== 1 || typeof parsed.keyId !== "string" || (parsed.mode !== "plain" && parsed.mode !== "passphrase" && parsed.mode !== "bound")) throw new Error(`${KEYS_FILE} is not valid.`);
    parsed.wraps = parsed.wraps && typeof parsed.wraps === "object" ? parsed.wraps : {};
    return parsed;
  }
  private save(file: KeysFile): void {
    const names = Object.keys(file.wraps);
    // Keep the most recently used PCs (insertion order: a PC's wrap is re-added when it changes).
    for (const name of names.slice(0, Math.max(0, names.length - MAX_WRAPS))) delete file.wraps[name];
    this.io.write(KEYS_FILE, `${JSON.stringify(file, null, 2)}\n`);
  }
  private localState(): Record<string, unknown> | undefined {
    const text = this.io.read(LOCAL_STATE);
    if (text === undefined) return undefined;
    try { const parsed = JSON.parse(text); return parsed && typeof parsed === "object" ? parsed : {}; } catch { return {}; }
  }
  /** The DPAPI blob Chromium will try to unwrap (without the "DPAPI" prefix). */
  private currentBlob(): Buffer | undefined {
    const osCrypt = this.localState()?.os_crypt as { encrypted_key?: unknown } | undefined;
    if (typeof osCrypt?.encrypted_key !== "string") return undefined;
    const raw = Buffer.from(osCrypt.encrypted_key, "base64");
    return raw.subarray(0, DPAPI_PREFIX.length).equals(DPAPI_PREFIX) ? raw.subarray(DPAPI_PREFIX.length) : undefined;
  }
  private installBlob(blob: Buffer): void {
    const state = this.localState() ?? {};
    const osCrypt = state.os_crypt && typeof state.os_crypt === "object" ? state.os_crypt as Record<string, unknown> : {};
    state.os_crypt = { ...osCrypt, encrypted_key: Buffer.concat([DPAPI_PREFIX, blob]).toString("base64") };
    this.io.write(LOCAL_STATE, JSON.stringify(state));
  }
  private remember(file: KeysFile, blob: Buffer): void {
    delete file.wraps[this.io.machine];
    file.wraps[this.io.machine] = blob.toString("base64");
  }

  // ---- passphrase sealing

  private seal(key: Buffer, passphrase: string): Sealed {
    const params = this.io.scrypt ?? SCRYPT;
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const kek = crypto.scryptSync(passphrase.normalize("NFC"), salt, 32, { ...params, maxmem: 256 * params.N * params.r + 1024 * 1024 });
    const cipher = crypto.createCipheriv("aes-256-gcm", kek, iv);
    cipher.setAAD(AAD);
    const data = Buffer.concat([cipher.update(key), cipher.final()]);
    return { ...params, salt: salt.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
  }
  private open(file: KeysFile, passphrase: string): Buffer {
    const sealed = file.sealed;
    if (!sealed) throw new Error(`${KEYS_FILE} has no sealed key.`);
    const { N, r, p } = sealed;
    // The file is not trusted: parameters it names must not be able to demand gigabytes or hours.
    if (![N, r, p].every((value) => Number.isSafeInteger(value) && value >= 1) || N > 1 << 20 || (N & (N - 1)) !== 0 || r > 16 || p > 4 || 256 * N * r > 512 * 1024 * 1024) throw new WrongPassphraseError();
    const kek = crypto.scryptSync(passphrase.normalize("NFC"), Buffer.from(sealed.salt, "base64"), 32, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 });
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", kek, Buffer.from(sealed.iv, "base64"));
      decipher.setAAD(AAD);
      decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
      const key = Buffer.concat([decipher.update(Buffer.from(sealed.data, "base64")), decipher.final()]);
      if (keyIdOf(key) !== file.keyId) throw new WrongPassphraseError();
      return key;
    } catch { throw new WrongPassphraseError(); }
  }
  /** The raw key: plain mode, this Windows user's wrap (bound), or the passphrase given. */
  private keyOf(file: KeysFile, passphrase?: string): Buffer {
    if (file.mode === "bound") {
      const known = file.wraps[this.io.machine] ? Buffer.from(file.wraps[this.io.machine], "base64") : undefined;
      const candidates = [this.currentBlob(), known].filter((blob): blob is Buffer => !!blob);
      const keys = this.io.dpapi.unprotect(candidates);
      const key = keys.find(k => !!k && keyIdOf(k) === file.keyId);
      if (!key) throw new Error("This data folder is bound to the Windows user that made it. Open it there to set a passphrase.");
      return key;
    }
    if (file.mode === "plain") {
      const key = Buffer.from(file.key ?? "", "base64");
      if (keyIdOf(key) !== file.keyId) throw new Error(`${KEYS_FILE} is damaged.`);
      return key;
    }
    if (passphrase === undefined) throw new Error("Enter the current passphrase.");
    return this.open(file, passphrase);
  }
  /** Wrap the key for this PC and make Chromium use it. Chromium reads Local State only at startup: a running app must restart. */
  private install(file: KeysFile, key: Buffer): Outcome {
    const [blob] = this.io.dpapi.protect([key]);
    if (!blob) return "error";
    this.installBlob(blob);
    this.remember(file, blob);
    this.save(file);
    return "ready";
  }

  // ---- lifecycle

  /** Before the app is ready (Chromium has not read Local State yet). */
  prepare(): Outcome {
    this.outcome = this.prepareInner();
    return this.outcome;
  }
  private prepareInner(): Outcome {
    const file = this.load();
    const current = this.currentBlob();
    if (!file) return current ? (this.adoptBlob(current) ? "ready" : "unrecoverable") : "fresh";
    const known = file.wraps[this.io.machine] ? Buffer.from(file.wraps[this.io.machine], "base64") : undefined;
    // Same PC as last time and nothing changed: no work, no PowerShell.
    if (current && known && current.equals(known)) return "ready";
    // Either the current Local State key or this PC's saved wrap may already be our key.
    const candidates = [current, known].filter((blob): blob is Buffer => !!blob);
    const keys = this.io.dpapi.unprotect(candidates);
    for (let i = 0; i < candidates.length; i++) {
      if (!keys[i] || keyIdOf(keys[i]!) !== file.keyId) continue;
      if (!current || !candidates[i].equals(current)) this.installBlob(candidates[i]);
      this.remember(file, candidates[i]);
      this.save(file);
      return "ready";
    }
    if (file.mode === "passphrase") return "locked";
    // Bound to another Windows user / PC: nothing here can unwrap the key.
    if (file.mode === "bound") return "unrecoverable";
    return this.install(file, this.keyOf(file));
  }
  private adoptBlob(blob: Buffer): boolean {
    const [key] = this.io.dpapi.unprotect([blob]);
    if (!key) return false;
    // Bound to this Windows user: the raw key is never written to the drive unless the user picks a passphrase.
    const file: KeysFile = { v: 1, keyId: keyIdOf(key), mode: "bound", wraps: {} };
    this.remember(file, blob);
    this.save(file);
    return true;
  }
  /** After a first run: record the key Chromium made, so the folder works on other PCs from now on. */
  adopt(): boolean {
    if (this.load()) return true;
    const current = this.currentBlob();
    if (!current || !this.adoptBlob(current)) return false;
    this.outcome = "ready";
    return true;
  }

  status(): PortableKeysStatus {
    const file = this.load();
    return { mode: file?.mode ?? "none", locked: this.outcome === "locked", outcome: this.outcome, computers: file ? Object.keys(file.wraps).length : 0 };
  }

  /** Locked on this PC: check the passphrase and install the key. Returns true when the app must restart to use it. */
  unlock(passphrase: string): boolean {
    const file = this.load();
    if (!file || file.mode !== "passphrase") return false;
    const result = this.install(file, this.open(file, passphrase));
    if (result !== "ready") throw new Error("Windows could not protect the key for this computer.");
    return true;
  }

  /** Protect the folder's key with a passphrase (or change it). */
  setPassphrase(passphrase: string, current?: string): void {
    if (passphrase.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters.`);
    if (!this.load()) this.adopt();
    const file = this.load();
    if (!file) throw new Error("No key has been made yet. Restart OpenCursor once, then try again.");
    // Chromium encrypted every stored value (secrets, cookies) with this key, and those stores are not ours to rewrite, so the key
    // itself is kept and sealed. What changes is where it lives: the plain copy is overwritten, never left on the drive.
    const key = this.keyOf(file, current);
    if (file.mode === "plain") this.io.scrub?.(KEYS_FILE);
    this.save({ v: 1, keyId: file.keyId, mode: "passphrase", sealed: this.seal(key, passphrase), wraps: file.wraps });
  }

  /** Back to no passphrase: the folder is bound to this Windows user again (the key is not written to the drive). */
  removePassphrase(current: string): void {
    const file = this.load();
    if (!file || file.mode !== "passphrase") return;
    const key = this.open(file, current);
    const [blob] = this.io.dpapi.protect([key]);
    if (!blob) throw new Error("Windows could not protect the key for this computer.");
    const bound: KeysFile = { v: 1, keyId: file.keyId, mode: "bound", wraps: { [this.io.machine]: blob.toString("base64") } };
    this.installBlob(blob);
    this.save(bound);
  }
}

/** Files under the data root; writes go through a temp file so a pulled drive never leaves half a file. */
export function folderIo(root: string, dpapi: Dpapi, machine = machineId()): PortableIo {
  return {
    machine, dpapi,
    read: name => { try { return fs.readFileSync(path.join(root, name), "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; } },
    write: (name, text) => {
      const target = path.join(root, name);
      const temp = `${target}.${process.pid}.tmp`;
      const fd = fs.openSync(temp, "w", 0o600);
      try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(temp, target);
    },
    scrub: name => {
      const target = path.join(root, name);
      try {
        const size = fs.statSync(target).size;
        const fd = fs.openSync(target, "r+");
        try { fs.writeSync(fd, crypto.randomBytes(size), 0, size, 0); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      } catch { /* nothing to scrub, or not writable: the replacement write still removes the key */ }
    },
  };
}
