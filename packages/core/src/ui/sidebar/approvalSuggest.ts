/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { ApprovalActionType } from "../../agent/approvalPolicy";

/** Strip a provider-scoped composite picker id ("<providerId>::<modelId>") to the real id. */
export function stripModelScope(id: string): string {
  const i = id.indexOf("::");
  return i >= 0 ? id.slice(i + 2) : id;
}

// Tools whose second word is a fixed subcommand (`git status`), not free input.
const SUBCOMMAND_TOOLS = new Set(["git", "npm", "pnpm", "yarn", "docker", "kubectl", "cargo", "go", "dotnet", "pip"]);
// Subcommands that run arbitrary scripts/packages: never widen past the exact command.
const OPEN_SUBCOMMANDS = new Set(["run", "exec", "x", "dlx", "create", "-c", "-e"]);
// Per tool: subcommands that install or run whatever their arguments name (a package, an image, a manifest, a script,
// a test binary). A rule for the subcommand alone would cover any of them, so only the exact command is suggested.
const NODE_PM_OPEN = ["install", "i", "add", "ci", "exec", "run", "run-script", "dlx", "x", "create", "init", "test", "t", "start", "stop", "restart", "rebuild", "publish", "link", "update", "up", "upgrade"];
const OPEN_BY_TOOL: Record<string, Set<string>> = {
  npm: new Set(NODE_PM_OPEN), pnpm: new Set(NODE_PM_OPEN), yarn: new Set(NODE_PM_OPEN),
  pip: new Set(["install", "download", "wheel"]),
  docker: new Set(["run", "exec", "build", "compose", "create", "start"]),
  cargo: new Set(["run", "install", "test", "bench", "build", "check"]),
  go: new Set(["run", "install", "test", "generate", "get", "build"]),
  dotnet: new Set(["run", "test", "build", "tool", "publish"]),
  kubectl: new Set(["exec", "apply", "run", "create", "replace", "patch", "cp", "debug"]),
  // These take options or operands that run a program or fetch from wherever they point.
  git: new Set(["clone", "fetch", "pull", "push", "submodule", "config", "rebase", "bisect", "filter-branch", "difftool", "mergetool", "archive", "ls-remote", "remote"]),
};
// Tools that are an open command whatever follows.
const OPEN_TOOLS = new Set(["npx", "pnpx", "bunx", "pipx", "uvx"]);
// Editor/VCS/CI config: auto-allowing writes here can run code later.
const SENSITIVE_DIR = /(^|\/)\.(vscode|git|github)(\/|$)/i;

/**
 * Suggest an allow/deny pattern for a subject, used to pre-fill the approval
 * prompt. Deliberately narrow: an exact command (or command + fixed
 * subcommand like `git status`), an exact path or its folder, an origin.
 */
export function suggestPattern(type: ApprovalActionType, toolName: string, subject: string): string | undefined {
  if (type === "shell") {
    const command = subject.trim().replace(/\s+/g, " ");
    const tokens = command.split(" ");
    if (!tokens[0]) return undefined;
    const sub = tokens[1];
    const tool = tokens[0].toLowerCase();
    if (OPEN_TOOLS.has(tool)) return command;
    if (SUBCOMMAND_TOOLS.has(tool) && sub && /^[a-z][\w-]*$/i.test(sub) && !OPEN_SUBCOMMANDS.has(sub.toLowerCase()) && !OPEN_BY_TOOL[tool]?.has(sub.toLowerCase())) {
      return `${tokens[0]} ${sub}`;
    }
    return command;
  }
  if (type === "edits" || type === "delete" || type === "outside") {
    const path = subject.replace(/\\/g, "/").trim();
    if (!path || SENSITIVE_DIR.test(path)) return undefined;
    if (type === "outside") {
      // Allowing the containing directory is the least-surprising default.
      const dir = path.split("/").slice(0, -1).join("/");
      return dir ? `${dir}/**` : undefined;
    }
    return path;
  }
  if (type === "web") {
    try { return `${new URL(subject).origin}/*`; } catch { return undefined; }
  }
  if (type === "mcp") return toolName;
  return undefined;
}
