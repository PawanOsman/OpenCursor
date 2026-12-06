/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { combineModes, permissionName, resolveSite } from "./sitePolicy";
import { normalizeBrowserSettings } from "./settings";

describe("resolveSite", () => {
  const s = normalizeBrowserSettings({ site: { defaults: { javascript: true, images: true, popups: "userGesture" }, rules: [{ pattern: "*.news.com", images: false, permissions: { geolocation: "allow" } }, { pattern: "x.news.com", javascript: false, popups: "block" }] } }).site;
  it("returns defaults when no rule matches", () => {
    expect(resolveSite(s, "https://other.org/")).toMatchObject({ javascript: true, images: true, popups: "userGesture" });
    expect(resolveSite(s, "https://other.org/").permissions.geolocation).toBe("block");
  });
  it("applies matching rules in order", () => {
    const r = resolveSite(s, "https://x.news.com/a");
    expect(r).toMatchObject({ javascript: false, images: false, popups: "block" });
    expect(r.permissions.geolocation).toBe("allow");
    expect(resolveSite(s, "https://y.news.com/").javascript).toBe(true);
  });
});

describe("permissions", () => {
  it("maps electron names", () => {
    expect(permissionName("geolocation")).toEqual(["geolocation"]);
    expect(permissionName("media", { mediaTypes: ["video"] })).toEqual(["camera"]);
    expect(permissionName("media", { mediaTypes: ["audio", "video"] })).toEqual(["camera", "microphone"]);
    expect(permissionName("openExternal")).toBeUndefined();
  });
  it("combines modes conservatively", () => {
    expect(combineModes(["allow", "ask"])).toBe("ask");
    expect(combineModes(["allow", "block", "ask"])).toBe("block");
    expect(combineModes(["allow"])).toBe("allow");
  });
});
