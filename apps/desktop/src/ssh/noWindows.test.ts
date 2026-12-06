/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "testSupport" ? [] : sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : [];
  });
}

describe("SSH code opens no windows and no OS boxes", () => {
  const roots = [__dirname, path.resolve(__dirname, "../../../../packages/core/src/remote")];
  it("never references BrowserWindow, native message boxes or electron dialogs", () => {
    const offenders = roots.flatMap(sources).filter(file => /BrowserWindow|showMessageBox|showErrorBox|from "electron"|dialog\.show/.test(fs.readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
  it("the only native picker is reached through the host shim (showOpenDialog)", () => {
    const text = roots.flatMap(sources).map(file => fs.readFileSync(file, "utf8")).join("\n");
    expect(text).toContain("vscode.window.showOpenDialog");
    expect(text).not.toMatch(/window\.open\(|alert\(|confirm\(/);
  });
});
