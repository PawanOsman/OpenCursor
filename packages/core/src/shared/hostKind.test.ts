/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import * as vscode from "@opencursor/host";
import { isDesktopHost } from "./hostKind";

vi.mock("vscode", () => ({ env: { appName: "Visual Studio Code" } }));

afterEach(() => { delete (vscode.env as { desktop?: boolean }).desktop; });

describe("isDesktopHost", () => {
  it("is false in the VS Code extension, which sets no desktop flag", () => {
    expect(isDesktopHost()).toBe(false);
  });

  it("follows the explicit desktop flag, whatever the app is called", () => {
    Object.assign(vscode.env, { appName: "Anything Else", desktop: true });
    expect(isDesktopHost()).toBe(true);
    Object.assign(vscode.env, { appName: "OpenCursor Desktop", desktop: false });
    expect(isDesktopHost()).toBe(false);
  });
});
