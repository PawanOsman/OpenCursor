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
import type { PortableKeysStatus } from "@opencursor/core/shared/portableKeysHost";
import { PortablePanel } from "./PortablePanel";
import { vscode } from "../../shared/vscode";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const posted = () => (vscode.postMessage as ReturnType<typeof vi.fn>).mock.calls.map(([message]) => message as { type: string; requestId: string; op: string; args?: { passphrase?: string; current?: string } });
const base: PortableKeysStatus = { portable: true, supported: true, mode: "none", locked: false, unrecoverable: false, computers: 1 };

/** Play the host: answer the newest request for `op`. */
async function answer(op: string, result: PortableKeysStatus) {
  const request = posted().filter((message) => message.op === op).pop()!;
  await act(async () => { window.dispatchEvent(new MessageEvent("message", { data: { type: "portableKeysRpcResult", requestId: request.requestId, result } })); });
}
async function type(label: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const submit = () => [...container.querySelectorAll<HTMLButtonElement>("button[type=submit]")].find((button) => /passphrase|Change/.test(button.textContent ?? ""))!;

beforeEach(async () => {
  vi.useFakeTimers();
  (vscode.postMessage as ReturnType<typeof vi.fn>).mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<PortablePanel />); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.useRealTimers(); });

describe("PortablePanel", () => {
  it("lets a passphrase be set on a new folder (bound to this Windows user)", async () => {
    await answer("status", { ...base, bound: true });
    expect(container.textContent).toContain("tied to this Windows user");
    expect(submit().disabled).toBe(true); // nothing typed yet
    await type("New passphrase", "correct horse");
    await type("Confirm new passphrase", "correct horse");
    expect(submit().disabled).toBe(false);
    await act(async () => { submit().click(); });
    const sent = posted().find((message) => message.op === "setPassphrase")!;
    expect(sent.args).toEqual({ passphrase: "correct horse", current: undefined });
    await answer("setPassphrase", { ...base, mode: "passphrase" });
    expect(container.textContent).toContain("Passphrase set.");
  });

  it("waits while the key is not recorded yet, and unlocks by itself once it is", async () => {
    await answer("status", base);
    expect(container.textContent).toContain("recorded a few seconds after the first start");
    await type("New passphrase", "correct horse");
    await type("Confirm new passphrase", "correct horse");
    expect(submit().disabled).toBe(true);
    const before = posted().filter((message) => message.op === "status").length;
    await act(async () => { vi.advanceTimersByTime(2100); });
    expect(posted().filter((message) => message.op === "status").length).toBe(before + 1);
    await answer("status", { ...base, bound: true });
    expect(submit().disabled).toBe(false);
    // No more polling once the key is there.
    const settled = posted().length;
    await act(async () => { vi.advanceTimersByTime(6000); });
    expect(posted().length).toBe(settled);
  });
});
