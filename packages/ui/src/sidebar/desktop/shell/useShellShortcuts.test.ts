/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { shellShortcutFor } from "./useShellShortcuts";

describe("shell shortcuts", () => {
  const key = (init: Partial<KeyboardEvent> & { key: string }) => shellShortcutFor({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...init });
  it("maps the documented keys", () => {
    expect(key({ key: "b", ctrlKey: true })).toBe("toggleSidebar");
    expect(key({ key: "O", ctrlKey: true, shiftKey: true })).toBe("newChat");
    expect(key({ key: "o", metaKey: true })).toBe("openFolder");
    expect(key({ key: "k", ctrlKey: true })).toBe("search");
    expect(key({ key: ",", ctrlKey: true })).toBe("settings");
    expect(key({ key: "ArrowLeft", altKey: true })).toBe("back");
    expect(key({ key: "ArrowRight", altKey: true })).toBe("forward");
    expect(key({ key: "=", ctrlKey: true })).toBe("zoomIn");
    expect(key({ key: "+", ctrlKey: true, shiftKey: true })).toBe("zoomIn");
    expect(key({ key: "-", ctrlKey: true })).toBe("zoomOut");
    expect(key({ key: "0", ctrlKey: true })).toBe("zoomReset");
    expect(key({ key: "F11" })).toBe("fullScreen");
  });
  it("leaves other keys and the dock's shortcuts alone", () => {
    expect(key({ key: "b" })).toBeUndefined();
    expect(key({ key: "d", ctrlKey: true, shiftKey: true })).toBeUndefined();
    expect(key({ key: "`", ctrlKey: true })).toBeUndefined();
    expect(key({ key: "ArrowLeft" })).toBeUndefined();
  });
});
