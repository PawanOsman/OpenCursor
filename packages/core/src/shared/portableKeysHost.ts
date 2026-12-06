/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Settings > Portable data (OpenCursor Desktop only): how the data folder's keys are protected when it travels between PCs.
// The desktop app registers its controller here; the settings panel forwards the page's portableKeysRpc requests to it.

export interface PortableKeysStatus {
  /** Running from a portable data folder. */
  portable: boolean;
  /** Carrying keys between PCs works on this platform (Windows). */
  supported: boolean;
  /** none: no key recorded yet (it is recorded shortly after the first start). */
  mode: "plain" | "passphrase" | "none";
  /** The key is held without a passphrase and only this Windows user on this PC can unwrap it (default for new folders). */
  bound?: boolean;
  /** A passphrase is needed before keys and sign-ins work on this PC. */
  locked: boolean;
  /** This folder was made on another PC by a version that did not record its key: keys saved there cannot be read here. */
  unrecoverable: boolean;
  /** PCs this folder has been unlocked on. */
  computers: number;
  dataFolder?: string;
}

export type PortableKeysOp = "status" | "setPassphrase" | "removePassphrase" | "unlock";

export interface PortableKeysHost {
  rpc(op: PortableKeysOp, args: unknown): Promise<unknown>;
}

let current: PortableKeysHost | undefined;
export function setPortableKeysHost(host: PortableKeysHost | undefined): void { current = host; }
export function getPortableKeysHost(): PortableKeysHost | undefined { return current; }
