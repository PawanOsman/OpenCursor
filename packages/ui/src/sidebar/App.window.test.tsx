/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// A long conversation mounts its newest turn groups and stands in for the older ones with empty boxes that mount as
// they come near the viewport. jsdom has no layout and no observers, so "near" is said by a stand-in observer here.
// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ESTIMATED_GROUP_HEIGHT, TAIL_MAX_GROUPS, TAIL_MIN_GROUPS, WINDOW_THRESHOLD } from "./turnWindow";

vi.mock("../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
vi.mock("./components/Composer", () => ({
  KIND_SVG: {}, applyFileIconTo: vi.fn(),
  Composer: () => <div data-testid="composer" />,
}));

let root: Root, container: HTMLDivElement;

class FakeIntersectionObserver {
  static instances = new Set<FakeIntersectionObserver>();
  targets = new Set<Element>();
  constructor(private readonly callback: IntersectionObserverCallback, readonly options?: IntersectionObserverInit) { FakeIntersectionObserver.instances.add(this); }
  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() { this.targets.clear(); FakeIntersectionObserver.instances.delete(this); }
  takeRecords() { return []; }
  near(targets: Element[]) {
    this.callback(targets.map((target) => ({ target, isIntersecting: true }) as IntersectionObserverEntry), this as unknown as IntersectionObserver);
  }
}
class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }

/** Says that these unmounted groups came near the viewport, through whichever observer watches them. */
function comeNear(groups: Element[]) {
  act(() => {
    for (const observer of [...FakeIntersectionObserver.instances]) {
      const watched = groups.filter((group) => observer.targets.has(group));
      if (watched.length) observer.near(watched);
    }
  });
}

async function mount(observers = true) {
  vi.resetModules();
  if (observers) {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  }
  const { App } = await import("./App");
  await act(async () => root.render(<App />));
}
function message(data: unknown) { act(() => window.dispatchEvent(new MessageEvent("message", { data }))); }

type TestTurn = { role: "user"; text: string } | { role: "assistant"; blocks: Record<string, unknown>[] };
/** `count` exchanges: a prompt and a one-block reply each. */
function exchanges(count: number, label = "A"): TestTurn[] {
  return Array.from({ length: count }, (_, index): TestTurn[] => [
    { role: "user", text: `${label} prompt ${index}` },
    { role: "assistant", blocks: [{ kind: "text", text: `${label} reply ${index}` }] },
  ]).flat();
}
function open(id: string, turns: TestTurn[], runningConvIds: string[] = []) {
  message({ type: "initialState", activeId: id, mode: "ask", selectedModel: "api::model-A", turns, personas: [], activePersonaId: "default", hasProviders: true, runningConvIds, uiPrefs: { motion: "reduced" } });
  message({ type: "conversations", list: [{ id, title: id, updatedAt: 1 }], activeId: id, runningConvIds });
}
const groups = () => [...container.querySelectorAll<HTMLElement>(".chat-messages > .chat-turn-group")];
const unmounted = () => groups().filter((group) => group.hasAttribute("data-unmounted"));
const mounted = () => groups().filter((group) => !group.hasAttribute("data-unmounted"));
const text = () => container.querySelector(".chat-messages")?.textContent ?? "";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  FakeIntersectionObserver.instances.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount()); container.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("short conversations", () => {
  it("mounts every group, with no stand-ins and no extra attributes, at the threshold", async () => {
    await mount();
    open("A", exchanges(WINDOW_THRESHOLD));
    expect(groups()).toHaveLength(WINDOW_THRESHOLD);
    expect(unmounted()).toHaveLength(0);
    expect(groups().every((group) => !group.hasAttribute("data-group-index") && group.style.height === "" && group.childElementCount > 0)).toBe(true);
    expect(text()).toContain("A reply 0");
    expect(text()).toContain(`A reply ${WINDOW_THRESHOLD - 1}`);
    expect(FakeIntersectionObserver.instances.size).toBe(0);
  });
});

describe("long conversations", () => {
  const COUNT = 80;
  // Each exchange weighs 3 (two turns and a block), so the opening tail runs to 20 groups.
  const TAIL = 20;

  it("mounts only the newest groups on opening", async () => {
    await mount();
    open("A", exchanges(COUNT));
    expect(TAIL).toBeGreaterThanOrEqual(TAIL_MIN_GROUPS);
    expect(TAIL).toBeLessThanOrEqual(TAIL_MAX_GROUPS);
    expect(groups()).toHaveLength(COUNT);
    expect(mounted()).toHaveLength(TAIL);
    expect(unmounted()).toHaveLength(COUNT - TAIL);
    // The unmounted ones are the oldest, in order, and hold nothing.
    expect(groups().slice(0, COUNT - TAIL).every((group) => group.hasAttribute("data-unmounted") && group.childElementCount === 0)).toBe(true);
    expect(text()).not.toContain("A reply 0");
    expect(text()).not.toContain(`A reply ${COUNT - TAIL - 1}`);
    expect(text()).toContain(`A reply ${COUNT - TAIL}`);
    expect(text()).toContain(`A reply ${COUNT - 1}`);
    expect(container.querySelectorAll(".msg.assistant")).toHaveLength(TAIL);
  });

  it("gives a stand-in the estimated height and its index", async () => {
    await mount();
    open("A", exchanges(COUNT));
    const first = groups()[0];
    expect(first.style.height).toBe(`${ESTIMATED_GROUP_HEIGHT}px`);
    expect(first.getAttribute("data-group-index")).toBe("0");
    expect(groups()[COUNT - 1].getAttribute("data-group-index")).toBe(String(COUNT - 1));
    expect(groups()[COUNT - 1].style.height).toBe("");
  });

  it("mounts a group in the same element when it comes near the viewport, and keeps it", async () => {
    await mount();
    open("A", exchanges(COUNT));
    const target = groups()[COUNT - TAIL - 1];
    const far = groups()[5];
    comeNear([target, far]);
    expect(groups()[COUNT - TAIL - 1]).toBe(target);
    expect(target.hasAttribute("data-unmounted")).toBe(false);
    expect(target.style.height).toBe("");
    expect(target.textContent).toContain(`A reply ${COUNT - TAIL - 1}`);
    expect(far.textContent).toContain("A reply 5");
    expect(unmounted()).toHaveLength(COUNT - TAIL - 2);
    // Still mounted after an unrelated render, and no longer watched.
    message({ type: "conversations", list: [{ id: "A", title: "renamed", updatedAt: 2 }], activeId: "A", runningConvIds: [] });
    expect(target.textContent).toContain(`A reply ${COUNT - TAIL - 1}`);
    expect([...FakeIntersectionObserver.instances].some((observer) => observer.targets.has(target))).toBe(false);
    expect([...FakeIntersectionObserver.instances].flatMap((observer) => [...observer.targets])).toHaveLength(COUNT - TAIL - 2);
  });

  it("watches the list with a margin of one viewport", async () => {
    await mount();
    open("A", exchanges(COUNT));
    const [observer] = [...FakeIntersectionObserver.instances];
    expect(FakeIntersectionObserver.instances.size).toBe(1);
    expect(observer.options?.root).toBe(container.querySelector(".chat-messages"));
    expect(observer.options?.rootMargin).toBe("100% 0px");
    expect(observer.targets.size).toBe(COUNT - TAIL);
  });

  it("stops watching once everything is mounted", async () => {
    await mount();
    open("A", exchanges(COUNT));
    comeNear(unmounted());
    expect(unmounted()).toHaveLength(0);
    expect(FakeIntersectionObserver.instances.size).toBe(0);
    expect(text()).toContain("A reply 0");
  });

  it("mounts a new exchange at the end and unmounts nothing", async () => {
    await mount();
    open("A", exchanges(COUNT));
    comeNear([groups()[3]]);
    message({ type: "runStarted", convId: "A", turns: [...exchanges(COUNT), { role: "user", text: "one more" }] });
    expect(groups()).toHaveLength(COUNT + 1);
    expect(mounted()).toHaveLength(TAIL + 2);
    expect(groups()[COUNT].hasAttribute("data-unmounted")).toBe(false);
    expect(groups()[COUNT].textContent).toContain("one more");
    expect(groups()[3].textContent).toContain("A reply 3");
    expect(groups()[COUNT - TAIL].textContent).toContain(`A reply ${COUNT - TAIL}`);
  });

  it("always mounts an old group whose tool still runs", async () => {
    await mount();
    const turns = exchanges(COUNT);
    (turns[5] as { blocks: Record<string, unknown>[] }).blocks.push({ kind: "tool", callId: "live", name: "Shell", input: { command: "sleep 100" }, status: "running" });
    open("A", turns, ["A"]);
    expect(groups()[2].hasAttribute("data-unmounted")).toBe(false);
    expect(groups()[2].textContent).toContain("A reply 2");
    expect(groups()[1].hasAttribute("data-unmounted")).toBe(true);
    expect(groups()[3].hasAttribute("data-unmounted")).toBe(true);
    expect(mounted()).toHaveLength(TAIL + 1);
  });

  it("starts over with the newest groups when another conversation opens", async () => {
    await mount();
    open("A", exchanges(COUNT));
    comeNear(unmounted());
    expect(unmounted()).toHaveLength(0);
    open("B", exchanges(60, "B"));
    expect(groups()).toHaveLength(60);
    expect(mounted()).toHaveLength(TAIL);
    expect(text()).not.toContain("B reply 0");
    expect(text()).toContain("B reply 59");
    expect(text()).not.toContain("A reply");
    // And a short one after it has no stand-ins at all.
    open("C", exchanges(4, "C"));
    expect(groups()).toHaveLength(4);
    expect(unmounted()).toHaveLength(0);
    expect(text()).toContain("C reply 0");
  });

  it("mounts everything where the observers do not exist", async () => {
    await mount(false);
    expect(typeof IntersectionObserver).toBe("undefined");
    open("A", exchanges(COUNT));
    expect(groups()).toHaveLength(COUNT);
    expect(unmounted()).toHaveLength(0);
    expect(groups().every((group) => !group.hasAttribute("data-group-index"))).toBe(true);
    expect(text()).toContain("A reply 0");
    expect(text()).toContain(`A reply ${COUNT - 1}`);
  });
});
