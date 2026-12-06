/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Dpapi } from "./dpapi";
import { parseDpapiOutput } from "./dpapi";
import { KEYS_FILE, LOCAL_STATE, PortableKeys, WrongPassphraseError, type KeysFile, type PortableIo } from "./portableKeys";

// A fake DPAPI: a wrap made on one PC only unwraps on that PC, like the real CurrentUser scope.
function fakeDpapi(pc: string, calls: { n: number }): Dpapi {
  const tag = Buffer.from(pc.padEnd(8, "_").slice(0, 8));
  const pad = crypto.createHash("sha256").update(pc).digest();
  const xor = (d: Buffer) => Buffer.from(d.map((byte, i) => byte ^ pad[i % pad.length]));
  return {
    protect: data => { calls.n++; return data.map(d => Buffer.concat([tag, crypto.randomBytes(4), xor(d)])); },
    unprotect: blobs => { calls.n++; return blobs.map(b => b.subarray(0, 8).equals(tag) ? xor(b.subarray(12)) : undefined); },
  };
}
/** One USB drive (shared files), used from several PCs. */
function drive() {
  const files = new Map<string, string>();
  const calls = { n: 0 };
  const on = (pc: string): PortableIo => ({
    machine: pc, dpapi: fakeDpapi(pc, calls), scrypt: { N: 1 << 10, r: 8, p: 1 },
    read: name => files.get(name), write: (name, text) => { files.set(name, text); },
  });
  /** What Chromium does on a first run: make a key and wrap it for this PC. */
  const chromiumFirstRun = (pc: string) => {
    const key = crypto.randomBytes(32);
    const [blob] = fakeDpapi(pc, { n: 0 }).protect([key]);
    files.set(LOCAL_STATE, JSON.stringify({ os_crypt: { encrypted_key: Buffer.concat([Buffer.from("DPAPI"), blob!]).toString("base64") }, other: 1 }));
    return key;
  };
  /** The key Chromium will get when it starts on this PC (undefined: it cannot unwrap Local State). */
  const chromiumKey = (pc: string) => {
    const state = JSON.parse(files.get(LOCAL_STATE)!);
    const raw = Buffer.from(state.os_crypt.encrypted_key, "base64");
    return fakeDpapi(pc, { n: 0 }).unprotect([raw.subarray(5)])[0];
  };
  const keys = () => JSON.parse(files.get(KEYS_FILE)!) as KeysFile;
  return { files, calls, on, chromiumFirstRun, chromiumKey, keys };
}

describe("PortableKeys", () => {
  it("does nothing for a brand-new folder, then adopts the key Chromium made", () => {
    const d = drive();
    expect(new PortableKeys(d.on("pcA")).prepare()).toBe("fresh");
    const key = d.chromiumFirstRun("pcA");
    expect(new PortableKeys(d.on("pcA")).adopt()).toBe(true);
    expect(d.keys().mode).toBe("bound");
    expect(d.keys().key).toBeUndefined();
    expect(JSON.stringify(d.keys())).not.toContain(key.toString("base64"));
  });

  it("without a passphrase the folder is bound to this PC and never writes the key", () => {
    const d = drive();
    const key = d.chromiumFirstRun("pcA");
    expect(new PortableKeys(d.on("pcA")).prepare()).toBe("ready"); // adopts on the next start
    expect(d.keys().mode).toBe("bound");
    expect(d.files.get(KEYS_FILE)).not.toContain(key.toString("base64"));
    expect(d.chromiumKey("pcB")).toBeUndefined();
    expect(new PortableKeys(d.on("pcB")).prepare()).toBe("unrecoverable");
    // Back on the first PC: its own saved wrap is put back.
    expect(new PortableKeys(d.on("pcA")).prepare()).toBe("ready");
    expect(d.chromiumKey("pcA")!.equals(key)).toBe(true);
    expect(JSON.parse(d.files.get(LOCAL_STATE)!).other).toBe(1);
  });

  it("keeps a legacy plain key readable and overwrites it when a passphrase is set", () => {
    const d = drive();
    const key = d.chromiumFirstRun("pcA");
    const wrap = JSON.parse(d.files.get(LOCAL_STATE)!).os_crypt.encrypted_key as string;
    d.files.set(KEYS_FILE, JSON.stringify({ v: 1, keyId: crypto.createHash("sha256").update("opencursor-portable-key-id\0").update(key).digest("hex").slice(0, 32), mode: "plain", key: key.toString("base64"), wraps: { pcA: wrap.slice(5) } }));
    expect(new PortableKeys(d.on("pcB")).prepare()).toBe("ready");
    expect(d.chromiumKey("pcB")!.equals(key)).toBe(true);
    const scrubbed: string[] = [];
    const a = new PortableKeys({ ...d.on("pcA"), scrub: name => scrubbed.push(name) });
    a.prepare();
    a.setPassphrase("correct horse");
    expect(scrubbed).toEqual([KEYS_FILE]);
    expect(d.keys().mode).toBe("passphrase");
    expect(d.files.get(KEYS_FILE)).not.toContain(key.toString("base64"));
  });

  it("starting again on the same PC needs no Windows call", () => {
    const d = drive();
    d.chromiumFirstRun("pcA");
    new PortableKeys(d.on("pcA")).prepare();
    d.calls.n = 0;
    expect(new PortableKeys(d.on("pcA")).prepare()).toBe("ready");
    expect(d.calls.n).toBe(0);
  });

  it("with a passphrase: locked on a new PC until unlocked, then remembered there", () => {
    const d = drive();
    const key = d.chromiumFirstRun("pcA");
    const a = new PortableKeys(d.on("pcA"));
    a.prepare();
    a.setPassphrase("correct horse");
    expect(d.keys().mode).toBe("passphrase");
    expect(d.keys().key).toBeUndefined();
    expect(JSON.stringify(d.keys())).not.toContain(key.toString("base64"));
    // The PC that set it keeps working without the passphrase.
    expect(new PortableKeys(d.on("pcA")).prepare()).toBe("ready");

    const b = new PortableKeys(d.on("pcB"));
    expect(b.prepare()).toBe("locked");
    expect(b.status()).toMatchObject({ mode: "passphrase", locked: true });
    expect(() => b.unlock("wrong one!")).toThrow(WrongPassphraseError);
    expect(b.unlock("correct horse")).toBe(true);
    expect(d.chromiumKey("pcB")!.equals(key)).toBe(true);
    expect(new PortableKeys(d.on("pcB")).prepare()).toBe("ready");
    // Moving back to the first PC asks nothing either.
    expect(new PortableKeys(d.on("pcA")).prepare()).toBe("ready");
    expect(d.chromiumKey("pcA")!.equals(key)).toBe(true);
  });

  it("changing or removing the passphrase needs the current one", () => {
    const d = drive();
    const key = d.chromiumFirstRun("pcA");
    const keys = new PortableKeys(d.on("pcA"));
    keys.prepare();
    keys.setPassphrase("first passphrase");
    expect(() => keys.setPassphrase("second passphrase")).toThrow(/current passphrase/);
    expect(() => keys.setPassphrase("second passphrase", "nope nope")).toThrow(WrongPassphraseError);
    keys.setPassphrase("second passphrase", "first passphrase");
    expect(() => keys.removePassphrase("first passphrase")).toThrow(WrongPassphraseError);
    keys.removePassphrase("second passphrase");
    expect(d.keys().mode).toBe("bound");
    expect(d.keys().key).toBeUndefined();
    expect(d.chromiumKey("pcA")!.equals(key)).toBe(true);
    // And a passphrase can be set again from the bound state.
    keys.setPassphrase("third passphrase");
    expect(d.keys().mode).toBe("passphrase");
  });

  it("rejects short passphrases", () => {
    const d = drive();
    d.chromiumFirstRun("pcA");
    const keys = new PortableKeys(d.on("pcA"));
    keys.prepare();
    expect(() => keys.setPassphrase("short")).toThrow(/at least/);
  });

  it("puts the folder key back when Chromium replaced it", () => {
    const d = drive();
    const key = d.chromiumFirstRun("pcA");
    new PortableKeys(d.on("pcA")).prepare();
    d.chromiumFirstRun("pcA"); // a new key in Local State (e.g. a run that could not read the old one)
    expect(new PortableKeys(d.on("pcA")).prepare()).toBe("ready");
    expect(d.chromiumKey("pcA")!.equals(key)).toBe(true);
  });

  it("reports a key from another PC that was never recorded", () => {
    const d = drive();
    d.chromiumFirstRun("pcA"); // an older version made this folder on pcA
    expect(new PortableKeys(d.on("pcB")).prepare()).toBe("unrecoverable");
    expect(d.files.has(KEYS_FILE)).toBe(false);
  });

  it("reads PowerShell's JSON, including its one-item form", () => {
    expect(parseDpapiOutput('"QUJD"', 1)[0]!.toString()).toBe("ABC");
    expect(parseDpapiOutput('["QUJD",""]', 2).map(b => b?.toString())).toEqual(["ABC", undefined]);
    expect(parseDpapiOutput("garbage", 1)).toEqual([undefined]);
  });
});

describe("sealed key parameters from the file", () => {
  it("refuses scrypt parameters that would demand huge memory or time", () => {
    const d = drive();
    d.chromiumFirstRun("pcA");
    const pk = new PortableKeys(d.on("pcA"));
    pk.adopt();
    pk.setPassphrase("correct horse battery");
    const file = d.keys();
    for (const bad of [{ N: 1 << 25 }, { r: 64 }, { p: 99 }, { N: 1000 }, { N: -1 }]) {
      d.files.set(KEYS_FILE, JSON.stringify({ ...file, sealed: { ...file.sealed, ...bad } }));
      expect(() => new PortableKeys(d.on("pcB")).unlock("correct horse battery"), JSON.stringify(bad)).toThrow(WrongPassphraseError);
    }
    d.files.set(KEYS_FILE, JSON.stringify(file));
    expect(new PortableKeys(d.on("pcB")).unlock("correct horse battery")).toBe(true);
  });
});
