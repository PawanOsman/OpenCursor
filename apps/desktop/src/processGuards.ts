/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Last-resort handlers: an error nobody caught must be logged (without secrets) instead of vanishing or taking the app down
// silently, and a crash while the app is still starting must tell the user instead of leaving no window and no explanation.
import * as os from "node:os";

/** Removes things that must not reach a log: bearer tokens, API-key shaped strings, key=value secrets and the home folder name. */
export function redactText(text: string, home: string = safeHome()): string {
  let out = String(text)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]")
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abprs]|AIza|AKIA)[-_A-Za-z0-9]{12,}/g, "[redacted-key]")
    .replace(/((?:api[-_]?key|token|secret|password|passphrase|authorization|cookie)["']?\s*[:=]\s*["']?)[^\s"',;&]{4,}/gi, "$1[redacted]");
  if (home && home.length > 3) out = out.split(home).join("~").split(home.replace(/\\/g, "/")).join("~");
  return out.slice(0, 8000);
}
function safeHome(): string { try { return os.homedir(); } catch { return ""; } }

export function describeError(error: unknown): string {
  if (error instanceof Error) return redactText(error.stack || `${error.name}: ${error.message}`);
  try { return redactText(typeof error === "string" ? error : JSON.stringify(error)); } catch { return redactText(String(error)); }
}

export interface ProcessLike {
  on(event: "unhandledRejection" | "uncaughtException", listener: (error: unknown) => void): unknown;
}
export interface GuardOptions {
  log(message: string): void;
  /** True until the main window is up. */
  starting(): boolean;
  showError(title: string, message: string): void;
  exit(code: number): void;
}

/** Installs the handlers; returns the two listeners (for tests). */
export function installProcessGuards(proc: ProcessLike, options: GuardOptions): { rejection(reason: unknown): void; exception(error: unknown): void } {
  let showing = false;
  const rejection = (reason: unknown) => { options.log(`Unhandled promise rejection: ${describeError(reason)}`); };
  const exception = (error: unknown) => {
    options.log(`Uncaught exception: ${describeError(error)}`);
    if (!options.starting() || showing) return;
    showing = true;
    try { options.showError("OpenCursor Desktop could not start", redactText(error instanceof Error ? error.message : String(error))); } catch { /* nothing more to do */ }
    options.exit(1);
  };
  proc.on("unhandledRejection", rejection);
  proc.on("uncaughtException", exception);
  return { rejection, exception };
}
