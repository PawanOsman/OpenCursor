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
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { activateOnKey } from "./a11y";

describe("activateOnKey", () => {
  it("activates on Enter and Space of the element itself, not on bubbled keys or other keys", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const action = vi.fn();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(<div role="button" tabIndex={0} id="b" onKeyDown={activateOnKey(action)}><input id="i" /></div>));
    const press = (el: Element, key: string) => act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
    const btn = container.querySelector("#b")!;
    press(btn, "Enter"); press(btn, " ");
    expect(action).toHaveBeenCalledTimes(2);
    press(btn, "a"); press(container.querySelector("#i")!, "Enter");
    expect(action).toHaveBeenCalledTimes(2);
    act(() => root.unmount()); container.remove(); vi.unstubAllGlobals();
  });
});
