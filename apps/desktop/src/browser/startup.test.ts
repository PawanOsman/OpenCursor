/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { App } from "electron";
import { applyBrowserStartupSwitches, processIsElevatedSync } from "./startup";

let userData: string;
const appendSwitch = vi.fn();
const fakeApp = () => ({ getPath: () => userData, commandLine: { appendSwitch } }) as unknown as App;
const writeStartup = (value: unknown) => {
  fs.mkdirSync(path.join(userData, "browser"), { recursive: true });
  fs.writeFileSync(path.join(userData, "browser", "startup.json"), JSON.stringify(value));
};

beforeEach(() => { userData = fs.mkdtempSync(path.join(os.tmpdir(), "oc-startup-")); appendSwitch.mockClear(); });
afterEach(() => { fs.rmSync(userData, { recursive: true, force: true }); });

describe("browser startup switches", () => {
  it("applies startup.json when the process is not elevated", () => {
    writeStartup({ hostResolverRules: "MAP a.test 10.0.0.5", diskCacheSizeBytes: 1_048_576, webrtcPolicy: "default" });
    applyBrowserStartupSwitches(fakeApp(), () => false);
    expect(appendSwitch).toHaveBeenCalledWith("host-resolver-rules", "MAP a.test 10.0.0.5");
    expect(appendSwitch).toHaveBeenCalledWith("disk-cache-size", "1048576");
  });
  it("ignores startup.json when the process is elevated", () => {
    writeStartup({ hostResolverRules: "MAP bank.example 203.0.113.9", diskCacheSizeBytes: 1_048_576, webrtcPolicy: "default" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      applyBrowserStartupSwitches(fakeApp(), () => true);
      expect(appendSwitch).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("elevated"));
    } finally { warn.mockRestore(); }
  });
  it("only checks elevation when there is something to apply", () => {
    const probe = vi.fn(() => true);
    applyBrowserStartupSwitches(fakeApp(), probe);
    writeStartup({ hostResolverRules: "", diskCacheSizeBytes: 0, webrtcPolicy: "default" });
    applyBrowserStartupSwitches(fakeApp(), probe);
    expect(probe).not.toHaveBeenCalled();
    expect(appendSwitch).not.toHaveBeenCalled();
  });
  it("answers the elevation probe without throwing", () => {
    expect(typeof processIsElevatedSync()).toBe("boolean");
  });
});
