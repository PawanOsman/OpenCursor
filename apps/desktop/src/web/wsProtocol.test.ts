/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { parseClientFrame, parseServerFrame } from "./wsProtocol";

describe("parseClientFrame", () => {
  it("accepts calls and messages on desktop and webview channels", () => {
    expect(parseClientFrame(JSON.stringify({ t: "call", id: 1, ch: "desktop:state", args: [] }))).toEqual({ t: "call", id: 1, ch: "desktop:state", args: [] });
    expect(parseClientFrame(JSON.stringify({ t: "send", ch: "webview:message", args: [{ type: "ready" }] }))).toEqual({ t: "send", ch: "webview:message", args: [{ type: "ready" }] });
  });

  it("refuses anything else", () => {
    for (const frame of [
      "not json", "[]", "null",
      { t: "call", id: 1, ch: "ELECTRON_BROWSER_REQUIRE", args: [] },
      { t: "call", id: 1, ch: "desktop:", args: [] },
      { t: "call", id: -1, ch: "desktop:state", args: [] },
      { t: "call", id: 1.5, ch: "desktop:state", args: [] },
      { t: "call", id: 1, ch: "desktop:state" },
      { t: "call", id: 1, ch: "desktop:state", args: new Array(9).fill(0) },
      { t: "other", ch: "desktop:state", args: [] },
    ]) expect(parseClientFrame(typeof frame === "string" ? frame : JSON.stringify(frame))).toBeUndefined();
  });
});

describe("parseServerFrame", () => {
  it("reads results and events", () => {
    expect(parseServerFrame(JSON.stringify({ t: "result", id: 1, ok: true, value: 2 }))).toMatchObject({ t: "result", id: 1 });
    expect(parseServerFrame(JSON.stringify({ t: "event", ch: "desktop:x", args: [] }))).toMatchObject({ t: "event" });
    expect(parseServerFrame("{")).toBeUndefined();
  });
});
