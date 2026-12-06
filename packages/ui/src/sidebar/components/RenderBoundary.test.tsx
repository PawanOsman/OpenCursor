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
import { RenderBoundary } from "./RenderBoundary";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function Boom(): React.ReactElement { throw new Error("bad turn"); }

describe("RenderBoundary", () => {
  it("contains a throwing turn, keeps siblings, and reveals raw text on demand", () => {
    act(() => root.render(<div>
      <RenderBoundary raw={() => "raw message"}><Boom /></RenderBoundary>
      <RenderBoundary><p id="ok">still here</p></RenderBoundary>
    </div>));
    expect(container.textContent).toContain("This message could not be displayed");
    expect(container.querySelector("#ok")?.textContent).toBe("still here");
    expect(container.textContent).not.toContain("raw message");
    act(() => { container.querySelector<HTMLButtonElement>(".render-error-toggle")!.click(); });
    expect(container.querySelector(".render-error-raw")?.textContent).toBe("raw message");
    act(() => { container.querySelector<HTMLButtonElement>(".render-error-toggle")!.click(); });
    expect(container.querySelector(".render-error-raw")).toBeNull();
  });

  it("retries when the reset key changes", () => {
    const view = (key: number, bad: boolean) => <RenderBoundary resetKey={key} raw={() => "x"}>{bad ? <Boom /> : <p id="fine">fine</p>}</RenderBoundary>;
    act(() => root.render(view(1, true)));
    expect(container.querySelector(".render-error")).not.toBeNull();
    act(() => root.render(view(2, false)));
    expect(container.querySelector("#fine")).not.toBeNull();
  });

  it("uses block wording and survives a raw callback that throws", () => {
    act(() => root.render(<RenderBoundary scope="block" raw={() => { throw new Error("no"); }}><Boom /></RenderBoundary>));
    expect(container.textContent).toContain("This block could not be displayed");
    act(() => { container.querySelector<HTMLButtonElement>(".render-error-toggle")!.click(); });
    expect(container.textContent).toContain("(no text available)");
  });
});
