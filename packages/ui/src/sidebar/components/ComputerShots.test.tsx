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
import { ComputerShots, LatestComputerCall, latestComputerCallId, validShots } from "./ComputerShots";
import { ToolCard } from "./Tool";
import type { ToolBlock } from "../types";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));

const JPEG = "data:image/jpeg;base64,/9j/AAAA";
let container: HTMLDivElement;
let root: Root;

const shot = (label: string, dataUrl = JPEG) => ({ dataUrl, width: 640, height: 360, label });
const block = (over: Partial<ToolBlock> = {}): ToolBlock => ({
  kind: "tool", callId: "c1", name: "Computer", status: "completed",
  input: { action: "left_click", coordinate: [412, 300] }, result: "Clicked left (412, 300) in \"Untitled - Notepad\".",
  shots: [shot("Clicked (412, 300)")], ...over,
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

const header = () => container.querySelector<HTMLButtonElement>(".computer-shots-head")!;
const thumb = () => container.querySelector<HTMLButtonElement>(".computer-shot");

describe("validShots", () => {
  it("keeps only inline image data URLs from persisted data", () => {
    expect(validShots([shot("a"), shot("b", "https://x/y.png"), shot("c", "data:text/html;base64,AAAA"), shot("d", "javascript:alert(1)"), null as never])).toHaveLength(1);
    expect(validShots(undefined)).toEqual([]);
  });
});

describe("latestComputerCallId", () => {
  it("finds the newest Computer block that has screenshots", () => {
    const turns = [
      { role: "assistant", blocks: [block({ callId: "old" })] },
      { role: "user" },
      { role: "assistant", blocks: [block({ callId: "newer" }), block({ callId: "no-shots", shots: undefined }), { kind: "text", text: "x" } as never] },
    ];
    expect(latestComputerCallId(turns as never)).toBe("newer");
    expect(latestComputerCallId([{ role: "user" }])).toBeUndefined();
  });
});

describe("ComputerShots", () => {
  it("renders nothing without valid screenshots", () => {
    act(() => root.render(<ComputerShots block={block({ shots: [shot("x", "https://x/y.png")] })} />));
    expect(container.querySelector(".computer-shots")).toBeNull();
  });

  it("shows a labelled thumbnail with alt text and no layout shift box", () => {
    act(() => root.render(<ComputerShots block={block()} />));
    const image = container.querySelector<HTMLImageElement>(".computer-shot img")!;
    expect(image.alt).toBe("Clicked (412, 300)");
    expect(image.getAttribute("loading")).toBe("lazy");
    expect(container.querySelector<HTMLElement>(".computer-shot-frame")!.style.aspectRatio).toBe("640 / 360");
    expect(container.querySelector(".computer-shot-caption")?.textContent).toBe("Clicked (412, 300)");
    expect(header().textContent).toBe("Clicked (412, 300)");
  });

  it("summarises several screenshots", () => {
    act(() => root.render(<ComputerShots block={block({ shots: [shot("a"), shot("b")] })} />));
    expect(header().textContent).toBe("2 screenshots");
    expect(container.querySelectorAll(".computer-shot")).toHaveLength(2);
  });

  it("is collapsible with the disclosure button", () => {
    act(() => root.render(<ComputerShots block={block()} />));
    expect(header().getAttribute("aria-expanded")).toBe("true");
    act(() => header().click());
    expect(header().getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(".animated-disclosure")?.getAttribute("aria-hidden")).toBe("true");
    act(() => header().click());
    expect(header().getAttribute("aria-expanded")).toBe("true");
  });

  it("is expanded for the newest screenshot of the chat and collapsed for older ones", () => {
    act(() => root.render(<LatestComputerCall.Provider value="other"><ComputerShots block={block()} /></LatestComputerCall.Provider>));
    expect(header().getAttribute("aria-expanded")).toBe("false");
    act(() => root.render(<LatestComputerCall.Provider value="c1"><ComputerShots block={block()} /></LatestComputerCall.Provider>));
    expect(header().getAttribute("aria-expanded")).toBe("true");
    act(() => root.render(<LatestComputerCall.Provider value="newer"><ComputerShots block={block()} /></LatestComputerCall.Provider>));
    expect(header().getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps a manual choice when a newer screenshot arrives", () => {
    act(() => root.render(<LatestComputerCall.Provider value="c1"><ComputerShots block={block()} /></LatestComputerCall.Provider>));
    act(() => header().click());
    act(() => root.render(<LatestComputerCall.Provider value="newer"><ComputerShots block={block()} /></LatestComputerCall.Provider>));
    expect(header().getAttribute("aria-expanded")).toBe("false");
  });

  it("opens the zoomable preview from a click or from Enter/Space on the focused thumbnail", () => {
    act(() => root.render(<ComputerShots block={block({ shots: [shot("first"), shot("second")] })} />));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    act(() => container.querySelectorAll<HTMLButtonElement>(".computer-shot")[1].click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog?.querySelector("img")?.getAttribute("src")).toBe(JPEG);
    // Thumbnails are real buttons: Enter and Space activate them natively.
    expect(thumb()!.tagName).toBe("BUTTON");
    expect(thumb()!.getAttribute("aria-label")).toBe("Enlarge screenshot: first");
  });
});

describe("Computer tool card", () => {
  it("labels the call with the action and keeps the screenshot visible after the card settles", () => {
    act(() => root.render(<ToolCard block={block()} />));
    expect(container.querySelector(".label")?.textContent).toBe("Click (412, 300)");
    expect(container.querySelector(".computer-shot img")).toBeTruthy();
    expect(container.querySelector(".tool-result")).toBeNull();
    act(() => container.querySelector<HTMLElement>(".tool-card-header")!.click());
    expect(container.querySelector(".tool-result.computer-text")?.textContent).toContain("Clicked left (412, 300)");
  });

  it("shows the live status while running and while waiting for approval", () => {
    const running = block({ status: "running", shots: undefined, result: undefined });
    act(() => root.render(<ToolCard block={running} />));
    expect(container.querySelector(".computer-live")?.textContent).toBe("Controlling your computer…");
    expect(container.querySelector(".tool-result")?.textContent).toBe("Running…");
    act(() => root.render(<ToolCard block={running} awaitingApproval />));
    expect(container.querySelector(".computer-live")?.textContent).toBe("Waiting for approval…");
  });

  it("renders an error result as text only", () => {
    act(() => root.render(<ToolCard block={block({ status: "error", result: "error: action limit reached (100/run)" })} />));
    act(() => container.querySelector<HTMLElement>(".tool-card-header")!.click());
    expect(container.querySelector(".computer-shot")).toBeNull();
    expect(container.querySelector(".tool-result")?.textContent).toContain("action limit reached");
  });

  it("survives partially streamed and malformed input", () => {
    for (const input of [undefined, null, "{\"act", {}, { action: 7 }, { action: "left_click", coordinate: "x" }, { action: "type", text: 5 }, { action: "left_click_drag", coordinate: [1, 2] }]) {
      act(() => root.render(<ToolCard block={block({ input, status: "running", shots: undefined })} />));
      expect(container.querySelector(".label")?.textContent).toBeTruthy();
    }
  });

  it("labels the main actions the way the transcript reads", () => {
    const label = (input: unknown) => { act(() => root.render(<ToolCard block={block({ input, shots: undefined, status: "completed" })} />)); return container.querySelector(".label")?.textContent; };
    expect(label({ action: "screenshot" })).toBe("Screenshot");
    expect(label({ action: "type", text: "hello" })).toBe('Type "hello"');
    expect(label({ action: "key", text: "ctrl+s" })).toBe("Press ctrl+s");
    expect(label({ action: "scroll", scroll_direction: "down", scroll_amount: 5, coordinate: [10, 20] })).toBe("Scroll down 5 (10, 20)");
  });
});
