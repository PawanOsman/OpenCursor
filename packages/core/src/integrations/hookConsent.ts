/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as vscode from "@opencursor/host";
import { createHash } from "crypto";
import { readFileSync, realpathSync, statSync } from "fs";
import * as path from "path";
import {
  PROJECT_HOOK_SOURCES,
  hooksFromContent,
  isProjectHookSource,
  listExternalHooks,
  readProjectHookFile,
  type ExternalHook,
} from "./externalHooks";

/**
 * Workspace hook files (<workspace>/.cursor/hooks.json, <workspace>/.claude/settings.json)
 * come from whoever authored the repository, so their commands only run after
 * the user approved that exact file content for that workspace, and only in a
 * trusted workspace. User-level hooks (~/.cursor, ~/.claude) are unaffected.
 */

const APPROVALS_KEY = "ocursor.hooks.projectApprovals";
const MAX_APPROVALS = 200;

let store: vscode.Memento | undefined;
/** Declined this session: do not re-prompt until the file content changes. */
const declined = new Set<string>();
/** Hook files too large for the dialog that the user opened in the editor this session: only these may then offer "Allow and Run". */
const reviewed = new Set<string>();
const MAX_HOOKS_SHOWN = 25;
const MAX_COMMAND_SHOWN = 1000;
const prompts = new Map<string, Promise<boolean>>();

/** Call once from activate(). Until then, project hooks are never run. */
export function initHookConsent(context: vscode.ExtensionContext): void {
  store = context.globalState;
  declined.clear();
  reviewed.clear();
}

const SCRIPT_EXT = /\.(?:[cm]?[jt]s|sh|bash|zsh|py|rb|pl|ps1|cmd|bat|php|lua|exe)$/i;
const MAX_SCRIPT_BYTES = 1024 * 1024;
const MAX_SCRIPTS = 20;

/** Words of a command line (quotes removed) that could name a workspace file: those with a separator or a script extension. */
function pathLikeTokens(command: string): string[] {
  // "$CLAUDE_PROJECT_DIR"/.claude/hooks/x.sh: the quotes end before the path, so unquote the variable first.
  command = command.replace(/["']?(\$\{?(?:CLAUDE_PROJECT_DIR|CURSOR_PROJECT_DIR|OPENCURSOR_PROJECT_DIR|PWD)\}?)["']?/gi, "$1");
  const tokens = [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
  // A package-script or make hook runs whatever its manifest says: the manifest is part of what was approved.
  const manifests = /(?:^|[\s;&|])(?:npm|pnpm|yarn|bun|npx|make)(?:\s|$)/.test(command) ? ["package.json", "Makefile"] : [];
  return [...tokens
    .map((t) => t.replace(/^[A-Za-z_][\w-]*=/, "").replace(/^[<>]+/, "").replace(/^(?:\$\{?(?:CLAUDE_PROJECT_DIR|CURSOR_PROJECT_DIR|OPENCURSOR_PROJECT_DIR|PWD)\}?|%[A-Z_]+%|\$env:[A-Z_]+)[\\/]?/i, ""))
    .filter((t) => t && !t.startsWith("-") && !/^[a-z][a-z0-9+.-]*:\/\//i.test(t) && (/[\\/]/.test(t) || SCRIPT_EXT.test(t))), ...manifests];
}

/**
 * Digest of the workspace files a hook command points at (`node .cursor/hooks/check.js`, `./scripts/gate.sh`).
 * Editing such a script changes the digest, so the approval key changes and the user is asked again.
 * Best effort: tokens that do not resolve to a regular file inside the workspace are ignored.
 */
export function referencedScriptsDigest(workspace: string, hooks: ExternalHook[]): string {
  let root: string;
  try { root = realpathSync(workspace); } catch { return ""; }
  const seen = new Map<string, string>();
  for (const hook of hooks) {
    for (const token of pathLikeTokens(hook.command)) {
      if (seen.size >= MAX_SCRIPTS) break;
      try {
        const resolved = realpathSync(path.resolve(root, token));
        const rel = path.relative(root, resolved);
        if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || seen.has(rel)) continue;
        const info = statSync(resolved);
        if (!info.isFile()) continue;
        const body = info.size > MAX_SCRIPT_BYTES ? `size:${info.size}:mtime:${info.mtimeMs}` : createHash("sha256").update(readFileSync(resolved)).digest("hex");
        seen.set(rel, body);
      } catch { /* not a file in the workspace */ }
    }
  }
  if (!seen.size) return "";
  return [...seen].sort(([a], [b]) => (a < b ? -1 : 1)).map(([rel, digest]) => `${rel}=${digest}`).join("\n");
}

export function projectHookApprovalKey(workspace: string, file: string, content: string, scriptsDigest = ""): string {
  const hash = createHash("sha256").update(workspace).update("\0").update(file).update("\0").update(content);
  // Without referenced scripts the key stays what earlier versions stored, so existing approvals remain valid.
  if (scriptsDigest) hash.update("\0scripts\0").update(scriptsDigest);
  return hash.digest("hex");
}

function summarize(hooks: ExternalHook[]): string {
  const lines = hooks.slice(0, MAX_HOOKS_SHOWN).map((h) => {
    const command = h.command.length > MAX_COMMAND_SHOWN ? `${h.command.slice(0, MAX_COMMAND_SHOWN)}… (truncated — use Open File to review)` : h.command;
    return `• ${h.event}${h.matcher ? ` [${h.matcher}]` : ""}: ${command}`;
  });
  if (hooks.length > MAX_HOOKS_SHOWN) lines.push(`…and ${hooks.length - MAX_HOOKS_SHOWN} more`);
  return lines.join("\n");
}

/** The dialog cannot show everything this file would run, so approving from it would approve commands nobody saw. */
function tooLargeToReview(hooks: ExternalHook[]): boolean {
  return hooks.length > MAX_HOOKS_SHOWN || hooks.some((h) => h.command.length > MAX_COMMAND_SHOWN);
}

async function ask(key: string, file: string, hooks: ExternalHook[]): Promise<boolean> {
  const allow = "Allow and Run";
  const review = "Open File";
  // Until the user has opened the file in the editor, a file the dialog cannot show in full offers no way to allow it.
  const mustOpenFirst = tooLargeToReview(hooks) && !reviewed.has(key);
  const choice = await vscode.window.showWarningMessage(
    mustOpenFirst
      ? `This workspace defines hooks in ${file}. This hook file is too large to review here. Open the file, then run the approve command again.`
      : `This workspace defines hooks in ${file}. They run shell commands on your machine whenever the agent acts. Only allow them if you trust this repository.`,
    { modal: true, detail: summarize(hooks) },
    ...(mustOpenFirst ? [review] : [allow, review]),
  );
  if (choice === review) {
    // Not a decision: skip for now and ask again on the next hook trigger.
    const opened = vscode.window.showTextDocument(vscode.Uri.file(file)).then(() => true, () => false);
    if (mustOpenFirst) { if (await opened) reviewed.add(key); }
    else void opened;
    return false;
  }
  if (mustOpenFirst || choice !== allow) {
    declined.add(key);
    return false;
  }
  const approvals = (store?.get<string[]>(APPROVALS_KEY, []) ?? []).filter((k) => k !== key);
  approvals.push(key);
  await store?.update(APPROVALS_KEY, approvals.slice(-MAX_APPROVALS));
  return true;
}

async function approved(key: string, file: string, hooks: ExternalHook[]): Promise<boolean> {
  if (!store) return false;
  if ((store.get<string[]>(APPROVALS_KEY, []) ?? []).includes(key)) return true;
  if (declined.has(key)) return false;
  let pending = prompts.get(key);
  if (!pending) {
    pending = ask(key, file, hooks).catch(() => false).finally(() => prompts.delete(key));
    prompts.set(key, pending);
  }
  return pending;
}

/**
 * External hooks that may run now: all user-level hooks, plus project hooks
 * whose current file content was approved in a trusted workspace. Commands are
 * parsed from the same bytes that were hashed for approval.
 */
export async function runnableExternalHooks(): Promise<ExternalHook[]> {
  const out = listExternalHooks().filter((h) => !isProjectHookSource(h.source));
  if (vscode.workspace.isTrusted !== true) return out;
  for (const source of PROJECT_HOOK_SOURCES) {
    const read = readProjectHookFile(source);
    if (!read) continue;
    const hooks = hooksFromContent(source, read.content);
    if (!hooks.length) continue;
    if (await approved(projectHookApprovalKey(read.workspace, read.file, read.content, referencedScriptsDigest(read.workspace, hooks)), read.file, hooks)) out.push(...hooks);
  }
  return out;
}
