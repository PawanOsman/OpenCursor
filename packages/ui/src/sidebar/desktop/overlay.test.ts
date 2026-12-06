/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { OVERLAY_SELECTOR } from "./overlay";

// The browser pane is a native view that paints above the DOM: every popup that can reach over it must be
// matched here so the view is swapped for a snapshot while the popup is open.
describe("OVERLAY_SELECTOR", () => {
  it.each(["dk-menu", "model-picker", "model-flyout model-picker", "mode-dropdown", "approval-menu", "attachment-menu-surface", "code-language-menu", "queue-menu", "oc-select-popup", "oc-date-calendar", "dk-pop"])("matches .%s", cls => {
    const el = document.createElement("div");
    el.className = cls;
    document.body.appendChild(el);
    expect(document.querySelector(OVERLAY_SELECTOR)).toBe(el);
    el.remove();
  });
  it("does not match tooltips", () => {
    const el = document.createElement("div");
    el.className = "context-tooltip t-tt";
    document.body.appendChild(el);
    expect(document.querySelector(OVERLAY_SELECTOR)).toBeNull();
    el.remove();
  });
});
