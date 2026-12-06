/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let systemDark = false;
const changeListeners: Array<() => void> = [];
beforeEach(() => {
  systemDark = false;
  changeListeners.length = 0;
  vi.stubGlobal("matchMedia", () => ({
    get matches() { return systemDark; },
    addEventListener: (_type: string, listener: () => void) => { changeListeners.push(listener); },
  }));
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
  document.body.className = "oc-desktop vscode-light";
  vi.resetModules();
});
afterEach(() => { vi.unstubAllGlobals(); document.body.className = ""; });

describe("desktop color scheme", () => {
  it("follows the system setting until a light or dark choice is made", async () => {
    const scheme = await import("./colorScheme");
    systemDark = true;
    scheme.initAppearance();
    expect(document.body.classList.contains("vscode-dark")).toBe(true);
    scheme.setAppearance("light");
    expect(document.body.classList.contains("vscode-light")).toBe(true);
    expect(document.body.classList.contains("vscode-dark")).toBe(false);
    systemDark = false;
    scheme.setAppearance("system");
    expect(document.body.classList.contains("vscode-light")).toBe(true);
    systemDark = true;
    for (const listener of changeListeners) listener();
    expect(document.body.classList.contains("vscode-dark")).toBe(true);
  });

  it("tells listeners the resolved scheme and remembers the choice for the next start", async () => {
    const scheme = await import("./colorScheme");
    scheme.initAppearance();
    const seen: boolean[] = [];
    scheme.onSchemeChange(dark => seen.push(dark));
    scheme.setAppearance("dark");
    expect(seen).toEqual([true]);
    expect(localStorage.getItem("oc.appearance")).toBe("dark");
    expect(scheme.normalizeAppearance("bogus")).toBe("system");
  });

  it("leaves a VS Code webview's theme classes alone", async () => {
    document.body.className = "vscode-light";
    const scheme = await import("./colorScheme");
    systemDark = true;
    scheme.initAppearance();
    scheme.setAppearance("dark");
    expect(document.body.className).toBe("vscode-light");
  });
});
