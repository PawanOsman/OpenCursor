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
import { DkMenu } from "../Menu";
import type { DkMenuItem } from "./menuTypes";
import { menuRow, openMenuPath } from "./menuTestUtils";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Host({ items, onClose }: { items: DkMenuItem[]; onClose(reason?: string): void }) {
  const anchor = React.useRef<HTMLButtonElement>(null);
  return <><button ref={anchor}>open</button><DkMenu anchor={anchor} items={items} label="Test menu" onClose={onClose} /></>;
}
const menus = () => [...document.querySelectorAll<HTMLElement>('[role="menu"]')];
const deepest = () => menus()[menus().length - 1];
const key = (name: string, init: KeyboardEventInit = {}) => act(() => { deepest().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init })); });
const activeText = () => { const id = deepest().getAttribute("aria-activedescendant"); return id ? document.getElementById(id)?.querySelector(".dk-menu-text")?.textContent : undefined; };
const hover = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
const mouseMove = (el: Element, x: number, y: number) => act(() => { el.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x, clientY: y })); });
const deepestBack = () => deepest().querySelector<HTMLElement>("[data-back]")!;

const leaf = (label: string, onSelect: () => void = vi.fn(), extra: { disabled?: boolean; keepOpen?: boolean } = {}): DkMenuItem => ({ label, onSelect, ...extra });
function tree(spies: { open?: () => void; deep?: () => void; keep?: () => void } = {}): DkMenuItem[] {
  return [
    leaf("Alpha"),
    { kind: "submenu", label: "File", items: [
      leaf("New chat", spies.open ?? vi.fn()),
      { kind: "submenu", label: "Recent", items: [leaf("Deep one", spies.deep ?? vi.fn()), leaf("Deep two")] },
      leaf("Zoom in", spies.keep ?? vi.fn(), { keepOpen: true }),
      leaf("Closed", vi.fn(), { disabled: true }),
    ] },
    { kind: "submenu", label: "Disabled sub", disabled: true, items: [leaf("Never")] },
    { kind: "submenu", label: "View", items: [{ kind: "radio", label: "Right", checked: true, onSelect: vi.fn() }, { kind: "check", label: "Sidebar", checked: false, onSelect: vi.fn() }] },
  ];
}

describe("DkMenu submenus", () => {
  it("exposes menu roles and aria for submenu rows and their levels", () => {
    act(() => root.render(<Host items={tree()} onClose={vi.fn()} />));
    const file = menuRow("File")!;
    expect(file.getAttribute("aria-haspopup")).toBe("menu");
    expect(file.getAttribute("aria-expanded")).toBe("false");
    act(() => file.click());
    expect(file.getAttribute("aria-expanded")).toBe("true");
    expect(menus()).toHaveLength(2);
    const child = menus()[1];
    expect(file.getAttribute("aria-controls")).toBe(child.id);
    expect(child.getAttribute("aria-labelledby")).toBe(file.id);
    expect(child.classList.contains("dk-menu")).toBe(true);
    expect(menuRow("Right")).toBeUndefined();
    act(() => menuRow("View")!.click());
    expect(menuRow("Right")!.getAttribute("role")).toBe("menuitemradio");
    expect(menuRow("Sidebar")!.getAttribute("role")).toBe("menuitemcheckbox");
    expect(file.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens on hover after a short delay and switches between sibling submenus", () => {
    vi.useFakeTimers();
    act(() => root.render(<Host items={tree()} onClose={vi.fn()} />));
    hover(menuRow("File")!);
    expect(menus()).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(150); });
    expect(menus()).toHaveLength(2);
    hover(menuRow("View")!);
    act(() => { vi.advanceTimersByTime(150); });
    expect(menus()).toHaveLength(2);
    expect(menuRow("Right")).toBeTruthy();
    expect(menuRow("New chat")).toBeUndefined();
    hover(menuRow("Alpha")!);
    expect(menus()).toHaveLength(1);
  });

  it("opens with ArrowRight/Enter/Space, focuses the first row and closes one level with ArrowLeft", () => {
    const onClose = vi.fn();
    act(() => root.render(<Host items={tree()} onClose={onClose} />));
    key("ArrowDown"); key("ArrowDown"); // File
    expect(activeText()).toBe("File");
    key("ArrowRight");
    expect(menus()).toHaveLength(2);
    expect(activeText()).toBe("New chat");
    expect(document.activeElement).toBe(menus()[1]);
    key("ArrowLeft");
    expect(menus()).toHaveLength(1);
    expect(activeText()).toBe("File");
    expect(document.activeElement).toBe(menus()[0]);
    key("Enter");
    expect(menus()).toHaveLength(2);
    key("Escape");
    expect(menus()).toHaveLength(1);
    key(" ");
    expect(menus()).toHaveLength(2);
    expect(onClose).not.toHaveBeenCalled();
    key("Escape"); key("Escape");
    expect(onClose).toHaveBeenCalledWith("escape");
  });

  it("ArrowRight on a plain row does nothing and disabled submenus never open", () => {
    act(() => root.render(<Host items={tree()} onClose={vi.fn()} />));
    key("ArrowDown");
    key("ArrowRight");
    expect(menus()).toHaveLength(1);
    act(() => menuRow("Disabled sub")!.click());
    expect(menus()).toHaveLength(1);
    key("End"); key("ArrowUp"); // skips the disabled submenu
    expect(activeText()).toBe("File");
  });

  it("selects a leaf of a nested level once and closes every level", () => {
    const deep = vi.fn(), onClose = vi.fn();
    act(() => root.render(<Host items={tree({ deep })} onClose={onClose} />));
    openMenuPath(["File", "Recent", "Deep one"]);
    expect(deep).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith("select");
  });

  it("keeps all levels open for a keepOpen leaf", () => {
    const keep = vi.fn(), onClose = vi.fn();
    act(() => root.render(<Host items={tree({ keep })} onClose={onClose} />));
    openMenuPath(["File", "Zoom in"]);
    expect(keep).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(menus()).toHaveLength(2);
  });

  it("treats pointerdown inside any level as inside and outside as a close", () => {
    const onClose = vi.fn();
    act(() => root.render(<Host items={tree()} onClose={onClose} />));
    act(() => menuRow("File")!.click());
    act(() => menuRow("Recent")!.click());
    act(() => { menuRow("Deep two")!.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(onClose).not.toHaveBeenCalled();
    act(() => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(onClose).toHaveBeenCalledWith("outside");
  });

  it("supports three levels of nesting", () => {
    act(() => root.render(<Host items={tree()} onClose={vi.fn()} />));
    openMenuPath(["File", "Recent"]);
    expect(menus()).toHaveLength(3);
    expect(menuRow("Deep one")).toBeTruthy();
  });

  it("type-ahead jumps by prefix, cycles on a repeated letter and resets when idle", () => {
    vi.useFakeTimers();
    const items: DkMenuItem[] = [leaf("Apple"), leaf("Avocado"), leaf("Banana"), leaf("Blank", vi.fn(), { disabled: true }), leaf("Bread")];
    act(() => root.render(<Host items={items} onClose={vi.fn()} />));
    key("b");
    expect(activeText()).toBe("Banana");
    key("r");
    expect(activeText()).toBe("Bread"); // the disabled row never matches
    act(() => { vi.advanceTimersByTime(800); });
    key("a");
    expect(activeText()).toBe("Apple");
    key("a"); // "aa" cycles
    expect(activeText()).toBe("Avocado");
    key("b", { ctrlKey: true }); // modifiers are ignored
    expect(activeText()).toBe("Avocado");
  });

  it("Home and End move within the deepest level", () => {
    act(() => root.render(<Host items={tree()} onClose={vi.fn()} />));
    act(() => menuRow("File")!.click());
    key("End");
    expect(activeText()).toBe("Zoom in");
    key("Home");
    expect(activeText()).toBe("New chat");
  });

  it("keeps the flyout open while the pointer travels inside the safe triangle", () => {
    vi.useFakeTimers();
    act(() => root.render(<Host items={tree()} onClose={vi.fn()} />));
    const file = menuRow("File")!, alpha = menuRow("Alpha")!;
    mouseMove(file, 200, 150);
    act(() => file.click());
    menus()[1].getBoundingClientRect = () => ({ left: 300, right: 500, top: 0, bottom: 300, width: 200, height: 300, x: 300, y: 0, toJSON() {} }) as DOMRect;
    // Crossing the neighbouring row on the way to the flyout does not close it.
    mouseMove(alpha, 250, 170);
    hover(alpha);
    act(() => { vi.advanceTimersByTime(100); });
    expect(menus()).toHaveLength(2);
    // Leaving the triangle (far below) closes it at once.
    mouseMove(alpha, 250, 900);
    hover(alpha);
    expect(menus()).toHaveLength(1);
  });

  it("keeps menus without submenus on the legacy DOM", () => {
    act(() => root.render(<Host items={[leaf("One"), { kind: "separator" }, { kind: "check", label: "Two", checked: true, onSelect: vi.fn() }]} onClose={vi.fn()} />));
    const menu = menus()[0];
    expect(menu.className).toBe("more-menu dk-menu");
    expect([...menu.children].map(c => c.getAttribute("role"))).toEqual(["menuitem", "separator", "menuitemcheckbox"]);
    expect(menu.querySelector("[aria-haspopup]")).toBeNull();
  });
});

describe("DkMenu drill mode", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  });

  it("replaces the list with a header and the children, and goes back", () => {
    const onClose = vi.fn(), deep = vi.fn();
    act(() => root.render(<Host items={tree({ deep })} onClose={onClose} />));
    act(() => menuRow("File")!.click());
    expect(menus()).toHaveLength(1);
    expect(menuRow("Alpha")).toBeUndefined();
    expect(deepestBack().textContent).toContain("File");
    act(() => menuRow("Recent")!.click());
    expect(menuRow("Deep one")).toBeTruthy();
    act(() => deepestBack().click());
    expect(menuRow("New chat")).toBeTruthy();
    key("ArrowLeft");
    expect(menuRow("Alpha")).toBeTruthy();
    act(() => menuRow("File")!.click());
    key("Escape");
    expect(menuRow("Alpha")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    openMenuPath(["File", "Recent", "Deep one"]);
    expect(deep).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith("select");
  });

  it("starts keyboard navigation below the back header", () => {
    act(() => root.render(<Host items={tree()} onClose={vi.fn()} />));
    key("ArrowDown"); key("ArrowDown");
    key("ArrowRight");
    expect(activeText()).toBe("New chat");
  });

  it("Home and End skip the back header", () => {
    act(() => root.render(<Host items={tree()} onClose={vi.fn()} />));
    key("ArrowDown"); key("ArrowDown"); key("ArrowRight");
    key("Home");
    expect(activeText()).toBe("New chat");
    key("End");
    expect(activeText()).toBe("Zoom in");
    key("ArrowDown");
    expect(activeText()).toBe("New chat");
  });
});

describe("DkMenu disabled rows", () => {
  it("use aria-disabled so hovering one still closes the sibling flyout, and clicks do nothing", () => {
    const onSelect = vi.fn();
    const items: DkMenuItem[] = [...tree(), { label: "Off", disabled: true, onSelect }];
    act(() => root.render(<Host items={items} onClose={vi.fn()} />));
    act(() => menuRow("File")!.click());
    expect(menus()).toHaveLength(2);
    const off = menuRow("Off")!;
    expect(off.getAttribute("aria-disabled")).toBe("true");
    expect(off.hasAttribute("disabled")).toBe(false);
    hover(off);
    act(() => off.click());
    expect(onSelect).not.toHaveBeenCalled();
  });
});


describe("DkMenu on a touch device", () => {
  it("drills in for (pointer: coarse) alone, ignores hover and tap-selects a nested leaf once", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("pointer: coarse"), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const onClose = vi.fn(), deep = vi.fn();
    act(() => root.render(<Host items={tree({ deep })} onClose={onClose} />));
    hover(menuRow("File")!);
    act(() => { vi.advanceTimersByTime(500); });
    expect(menuRow("New chat")).toBeUndefined(); // hover never opens a level in drill mode
    act(() => menuRow("File")!.click());
    expect(menus()).toHaveLength(1);
    expect(deepestBack()).toBeTruthy();
    act(() => menuRow("Recent")!.click());
    act(() => menuRow("Deep one")!.click());
    expect(deep).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith("select");
  });

  it("uses flyouts again on a fine pointer", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    act(() => root.render(<Host items={tree()} onClose={vi.fn()} />));
    act(() => menuRow("File")!.click());
    expect(menus()).toHaveLength(2);
  });
});
