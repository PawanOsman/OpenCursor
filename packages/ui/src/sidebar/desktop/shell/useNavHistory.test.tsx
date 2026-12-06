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
import { emptyNav, NAV_LIMIT, recordVisit, stepNav, useNavHistory, type NavHistory } from "./useNavHistory";

const all = () => true;

describe("nav stack", () => {
  it("records visits, ignores duplicates and drops forward entries", () => {
    let s = recordVisit(emptyNav, "a");
    s = recordVisit(recordVisit(s, "a"), "b");
    s = recordVisit(s, "c");
    expect(s).toEqual({ stack: ["a", "b", "c"], index: 2 });
    s = stepNav(s, -1, all).state;
    expect(s.index).toBe(1);
    s = recordVisit(s, "d");
    expect(s).toEqual({ stack: ["a", "b", "d"], index: 2 });
  });

  it("skips deleted conversations but keeps the new-chat entry", () => {
    const s = { stack: ["a", "gone", "", "c"], index: 3 };
    const exists = (key: string) => key !== "gone";
    expect(stepNav(s, -1, exists)).toMatchObject({ target: "", state: { index: 2 } });
    expect(stepNav({ ...s, index: 2 }, -1, exists)).toMatchObject({ target: "a", state: { index: 0 } });
    expect(stepNav({ ...s, index: 0 }, -1, exists).target).toBeUndefined();
    expect(stepNav(s, 1, exists).target).toBeUndefined();
  });

  it("bounds the stack", () => {
    let s = emptyNav;
    for (let i = 0; i < NAV_LIMIT + 20; i++) s = recordVisit(s, String(i));
    expect(s.stack).toHaveLength(NAV_LIMIT);
    expect(s.index).toBe(NAV_LIMIT - 1);
  });
});

describe("useNavHistory", () => {
  let root: Root, container: HTMLDivElement, nav: NavHistory, go: ReturnType<typeof vi.fn<(key: string) => void>>;
  function Probe({ activeId }: { activeId: string | undefined }) {
    nav = useNavHistory(activeId, ["a", "b"], go);
    return null;
  }
  const render = (activeId: string | undefined) => act(() => root.render(<Probe activeId={activeId} />));
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    go = vi.fn();
    container = document.createElement("div");
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });

  it("goes back and forward without recording the replayed visit", () => {
    render("a"); render("b");
    expect(nav.canBack).toBe(true);
    expect(nav.canForward).toBe(false);
    act(() => nav.back());
    expect(go).toHaveBeenLastCalledWith("a");
    render("a");
    expect(nav.canBack).toBe(false);
    expect(nav.canForward).toBe(true);
    act(() => nav.forward());
    expect(go).toHaveBeenLastCalledWith("b");
    render("b");
    expect(nav.canForward).toBe(false);
  });

  it("keeps recording visits after a step that never arrived", () => {
    render("a"); render("b");
    act(() => nav.back());
    expect(go).toHaveBeenLastCalledWith("a");
    // The conversation "a" could not be opened and the user went elsewhere instead.
    render(undefined); render("b");
    expect(nav.canBack).toBe(true);
    go.mockClear();
    act(() => nav.back());
    expect(go).toHaveBeenLastCalledWith("");
  });

  it("maps a new chat to the empty key", () => {
    render("a"); render(undefined);
    act(() => nav.back());
    expect(go).toHaveBeenLastCalledWith("a");
  });
});
