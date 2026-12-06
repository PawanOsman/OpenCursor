/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNavGate, deltaForMouseButton, modalOpen, NAV_STEP_EVENT, useMouseNav } from "./mouseNav";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("nav gate", () => {
  it("maps buttons 3 and 4 only", () => {
    expect([0, 1, 2, 3, 4, 5].map(deltaForMouseButton)).toEqual([undefined, undefined, undefined, -1, 1, undefined]);
  });
  it("merges the other source's report of the same click, but never drops two presses from one source", () => {
    let t = 1000;
    const gate = createNavGate(() => t, 300);
    expect(gate(-1, "dom")).toBe(true);
    t += 50;
    expect(gate(-1, "dom")).toBe(true); // a second fast click
    t += 50;
    expect(gate(-1, "os")).toBe(false); // the OS twin of that click
    expect(gate(-1, "os")).toBe(true); // consumed: the next one is a real press
    expect(gate(1, "dom")).toBe(true);
    t += 400;
    expect(gate(1, "os")).toBe(true); // too late to be a twin
  });
  it("detects an open modal", () => {
    expect(modalOpen()).toBe(false);
    const m = document.createElement("div"); m.setAttribute("aria-modal", "true"); document.body.append(m);
    expect(modalOpen()).toBe(true);
    m.remove();
  });
});

describe("useMouseNav", () => {
  let root: Root, container: HTMLDivElement, back: ReturnType<typeof vi.fn<() => void>>, forward: ReturnType<typeof vi.fn<() => void>>;
  function Probe() { useMouseNav({ back, forward }); return null; }
  beforeEach(() => {
    back = vi.fn<() => void>(); forward = vi.fn<() => void>();
    container = document.createElement("div"); document.body.append(container);
    root = createRoot(container);
    act(() => { root.render(<Probe />); });
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); });
  const mouse = (type: string, button: number) => {
    const event = new MouseEvent(type, { button, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return event;
  };

  it("steps back and forward on buttons 3 and 4 and cancels the default", () => {
    expect(mouse("mousedown", 3).defaultPrevented).toBe(true);
    expect(mouse("mouseup", 3).defaultPrevented).toBe(true);
    expect(back).toHaveBeenCalledTimes(1);
    expect(mouse("mouseup", 4).defaultPrevented).toBe(true);
    expect(forward).toHaveBeenCalledTimes(1);
    expect(mouse("auxclick", 3).defaultPrevented).toBe(true);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("does not step while a modal dialog is open", () => {
    const m = document.createElement("div"); m.setAttribute("aria-modal", "true"); document.body.append(m);
    mouse("mouseup", 3);
    window.dispatchEvent(new MessageEvent(NAV_STEP_EVENT, { data: 1 }));
    m.remove();
    expect(back).not.toHaveBeenCalled();
    expect(forward).not.toHaveBeenCalled();
  });

  it("steps twice for two fast clicks", () => {
    mouse("mouseup", 3); mouse("mouseup", 3);
    expect(back).toHaveBeenCalledTimes(2);
  });

  it("leaves the other buttons alone", () => {
    for (const button of [0, 1, 2]) { expect(mouse("mouseup", button).defaultPrevented).toBe(false); expect(mouse("mousedown", button).defaultPrevented).toBe(false); }
    expect(back).not.toHaveBeenCalled();
    expect(forward).not.toHaveBeenCalled();
  });

  it("takes the step relayed by the main process and merges it with the DOM event of the same click", () => {
    window.dispatchEvent(new MessageEvent(NAV_STEP_EVENT, { data: -1 }));
    mouse("mouseup", 3);
    expect(back).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new MessageEvent(NAV_STEP_EVENT, { data: 1 }));
    expect(forward).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new MessageEvent(NAV_STEP_EVENT, { data: 7 }));
    expect(back).toHaveBeenCalledTimes(1);
    expect(forward).toHaveBeenCalledTimes(1);
  });
});
