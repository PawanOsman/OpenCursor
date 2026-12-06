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
import { accentStyle } from "@opencursor/core/shared/accentColor";
import { applyAccent, initAccent, normalizeAccent, readableOn } from "./accentColor";

describe("accent color", () => {
  it("normalizes hex colors and rejects everything else", () => {
    expect(normalizeAccent("#ABC")).toBe("#aabbcc");
    expect(normalizeAccent(" #6E00FF ")).toBe("#6e00ff");
    for (const bad of ["red", "#12345", "#gggggg", "", undefined, 5, "rgb(1,2,3)"]) expect(normalizeAccent(bad)).toBeUndefined();
  });
  it("picks readable text for the accent", () => {
    expect(readableOn("#6e00ff")).toBe("#ffffff");
    expect(readableOn("#ffe14d")).toBe("#111111");
    expect(readableOn("#000000")).toBe("#ffffff");
  });
  it("sets and clears the brand variables on the body", () => {
    applyAccent("#ff8800");
    expect(document.body.style.getPropertyValue("--brand")).toBe("#ff8800");
    expect(document.body.style.getPropertyValue("--brand-fg")).toBe("#111111");
    applyAccent("not a color");
    expect(document.body.style.getPropertyValue("--brand")).toBe("");
    applyAccent("#6e00ff");
    expect(document.body.style.getPropertyValue("--brand")).toBe("");
  });
  it("remembers the accent so the next page paints with it", () => {
    document.body.removeAttribute("style");
    applyAccent("#ff8800");
    document.body.removeAttribute("style");
    initAccent();
    expect(document.body.style.getPropertyValue("--brand")).toBe("#ff8800");
    applyAccent("");
    expect(localStorage.getItem("oc.accent")).toBeNull();
  });
  it("does not override a color the host already wrote into the page", () => {
    document.body.setAttribute("style", "--brand:#123456");
    localStorage.setItem("oc.accent", "#ff8800");
    initAccent();
    expect(document.body.style.getPropertyValue("--brand")).toBe("#123456");
    document.body.removeAttribute("style");
  });
  it("renders the host's inline style only for a custom color", () => {
    expect(accentStyle("")).toBe("");
    expect(accentStyle("#6E00FF")).toBe("");
    expect(accentStyle("javascript:alert(1)")).toBe("");
    expect(accentStyle("#ff8800")).toBe("--brand:#ff8800;--brand-fg:#111111");
  });
});
