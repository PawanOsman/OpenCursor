/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { errorCode, errorText, getDesktopApi, normalizeBrowserUrl } from "./desktopApi";

describe("desktop contract helpers", () => {
  it("normalizes what a user types in the address field", () => {
    expect(normalizeBrowserUrl("3000")).toBe("http://localhost:3000/");
    expect(normalizeBrowserUrl("localhost:5173/app")).toBe("http://localhost:5173/app");
    expect(normalizeBrowserUrl("example.com")).toBe("https://example.com/");
    expect(normalizeBrowserUrl(" https://example.com/a?b=1 ")).toBe("https://example.com/a?b=1");
  });
  it("refuses anything but http(s) without credentials", () => {
    for (const bad of ["", "javascript:alert(1)", "file:///C:/Windows/win.ini", "data:text/html,x", "chrome://gpu", "ftp://host/x", "https://user:pw@example.com", "http://exa mple.com", "x".repeat(9000)]) {
      expect(normalizeBrowserUrl(bad)).toBeNull();
    }
  });
  it("reads the error code the main process puts in front of a message", () => {
    const error = new Error("Error invoking remote method 'desktop:fs:read': Error: [TOO_LARGE] File is bigger than 8 MiB.");
    expect(errorCode(error)).toBe("TOO_LARGE");
    expect(errorText(error)).toBe("File is bigger than 8 MiB.");
    expect(errorCode(new Error("plain"))).toBeUndefined();
    expect(errorText("[BAD_PATH] Outside the folder.")).toBe("Outside the folder.");
  });
  it("has no desktop bridge outside the Electron app", () => {
    expect(getDesktopApi()).toBeUndefined();
  });
});
