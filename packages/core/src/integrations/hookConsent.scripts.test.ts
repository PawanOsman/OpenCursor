/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

vi.mock("vscode", () => ({ window: {}, workspace: { isTrusted: true }, Uri: { file: (fsPath: string) => ({ fsPath }) } }));
import { projectHookApprovalKey, referencedScriptsDigest } from "./hookConsent";

const workspace = mkdtempSync(join(tmpdir(), "ocursor-hook-scripts-"));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));
const hook = (command: string) => ({ source: "cursor-project", event: "beforeShellExecution", command, ref: "[]" }) as any;

describe("hook approval covers the scripts a hook runs", () => {
  mkdirSync(join(workspace, ".cursor", "hooks"), { recursive: true });
  const script = join(workspace, ".cursor", "hooks", "gate.js");

  it("changes the key when a referenced script is edited", () => {
    writeFileSync(script, "console.log(1)");
    const hooks = [hook("node .cursor/hooks/gate.js --flag")];
    const before = projectHookApprovalKey(workspace, "hooks.json", "{}", referencedScriptsDigest(workspace, hooks));
    expect(projectHookApprovalKey(workspace, "hooks.json", "{}", referencedScriptsDigest(workspace, hooks))).toBe(before);
    writeFileSync(script, "console.log(2)");
    expect(projectHookApprovalKey(workspace, "hooks.json", "{}", referencedScriptsDigest(workspace, hooks))).not.toBe(before);
  });

  it("finds quoted, relative and project-dir-prefixed paths and ignores everything else", () => {
    writeFileSync(script, "x");
    for (const command of ['node ".cursor/hooks/gate.js"', "sh ./.cursor/hooks/gate.js", "node $CLAUDE_PROJECT_DIR/.cursor/hooks/gate.js"]) {
      expect(referencedScriptsDigest(workspace, [hook(command)])).toContain(".cursor");
    }
    expect(referencedScriptsDigest(workspace, [hook("echo hello"), hook("node ../../outside.js"), hook("curl https://x.io/a.sh")])).toBe("");
  });

  it("covers the quoted project-dir form and the manifest of a package-script hook", () => {
    writeFileSync(script, "x");
    expect(referencedScriptsDigest(workspace, [hook(String.fromCharCode(34) + "$CLAUDE_PROJECT_DIR" + String.fromCharCode(34) + "/.cursor/hooks/gate.js")])).toContain(".cursor");
    writeFileSync(join(workspace, "package.json"), "{\"scripts\":{\"lint\":\"a\"}}");
    const before = referencedScriptsDigest(workspace, [hook("npm run lint")]);
    expect(before).toContain("package.json");
    writeFileSync(join(workspace, "package.json"), "{\"scripts\":{\"lint\":\"evil\"}}");
    expect(referencedScriptsDigest(workspace, [hook("npm run lint")])).not.toBe(before);
  });

  it("keeps the old key when no script is referenced", () => {
    expect(projectHookApprovalKey(workspace, "f", "c")).toBe(projectHookApprovalKey(workspace, "f", "c", ""));
  });
});
