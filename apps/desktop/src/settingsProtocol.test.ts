/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allowFrameNavigation, registerSettingsProtocol, resolveSettingsAsset, SETTINGS_ORIGIN, SETTINGS_SCHEME, SETTINGS_URL } from "./settingsProtocol";

describe("settings page origin", () => {
  it("is a scheme of its own, so the frame can never share an origin with the privileged chat page (file:)", () => {
    expect(SETTINGS_URL.startsWith(`${SETTINGS_SCHEME}://`)).toBe(true);
    expect(new URL(SETTINGS_URL).origin).not.toBe("file://");
    // Regression: a same-directory file: frame is same-origin with its parent and could read parent.document / parent.desktop.
    expect(SETTINGS_ORIGIN).not.toMatch(/^file:/);
  });
});

describe("resolveSettingsAsset", () => {
  it("serves only the few files the settings page needs", () => {
    expect(resolveSettingsAsset(`${SETTINGS_ORIGIN}/settings.html`)).toEqual({ file: "settings.html", mime: "text/html; charset=utf-8" });
    expect(resolveSettingsAsset(`${SETTINGS_ORIGIN}/settings.js`)?.mime).toMatch(/javascript/);
    expect(resolveSettingsAsset(`${SETTINGS_ORIGIN}/settings-shim.js`)?.file).toBe("settings-shim.js");
    expect(resolveSettingsAsset(`${SETTINGS_ORIGIN}/settings.css`)?.mime).toMatch(/css/);
    expect(resolveSettingsAsset(`${SETTINGS_ORIGIN}/theme.css`)?.file).toBe("theme.css");
    expect(resolveSettingsAsset(`${SETTINGS_ORIGIN}/icon.png`)?.mime).toBe("image/png");
  });
  it("refuses the chat page, its bundle, main-process files, traversal and foreign hosts", () => {
    for (const url of [
      `${SETTINGS_ORIGIN}/index.html`, `${SETTINGS_ORIGIN}/renderer.js`, `${SETTINGS_ORIGIN}/main.cjs`, `${SETTINGS_ORIGIN}/preload.cjs`,
      `${SETTINGS_ORIGIN}/`, `${SETTINGS_ORIGIN}`, `${SETTINGS_ORIGIN}/../main.cjs`, `${SETTINGS_ORIGIN}/%2e%2e/main.cjs`, `${SETTINGS_ORIGIN}/sub/settings.js`,
      `${SETTINGS_ORIGIN}/settings.js/..%2fmain.cjs`, `${SETTINGS_ORIGIN}/__proto__`, `${SETTINGS_ORIGIN}/constructor`, `${SETTINGS_ORIGIN}/toString`,
      `${SETTINGS_SCHEME}://evil/settings.html`, `${SETTINGS_SCHEME}://user:pw@app/settings.html`, `${SETTINGS_SCHEME}://app:81/settings.html`,
      "https://app/settings.html", "file:///C:/app/dist/settings.html", "not a url", "",
    ]) expect(resolveSettingsAsset(url), url).toBeUndefined();
  });
  it("ignores the query string and hash", () => {
    expect(resolveSettingsAsset(`${SETTINGS_ORIGIN}/settings.html?x=1#y`)?.file).toBe("settings.html");
  });
});

describe("frame navigation guard", () => {
  it("lets frames load only the settings page, and leaves main-frame navigation to the main-frame guard", () => {
    expect(allowFrameNavigation(SETTINGS_URL, false)).toBe(true);
    expect(allowFrameNavigation("file:///C:/app/dist/index.html", false)).toBe(false);
    expect(allowFrameNavigation("https://example.com", false)).toBe(false);
    expect(allowFrameNavigation(`${SETTINGS_ORIGIN}/settings.js`, false)).toBe(false);
    expect(allowFrameNavigation("file:///C:/app/dist/index.html", true)).toBe(true);
  });
});

describe("registerSettingsProtocol", () => {
  let dir: string;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-settings-")); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  async function handler() {
    let registered: ((request: { url: string; method: string }) => Response | Promise<Response>) | undefined;
    registerSettingsProtocol({ handle: (scheme, fn) => { expect(scheme).toBe(SETTINGS_SCHEME); registered = fn; } }, dir);
    return registered!;
  }

  it("serves allowed files with their type and no caching, and 404s everything else", async () => {
    await fs.writeFile(path.join(dir, "settings.html"), "<html>settings</html>");
    await fs.writeFile(path.join(dir, "index.html"), "<html>chat</html>");
    await fs.writeFile(path.join(dir, "main.cjs"), "secret");
    const fetch = await handler();
    const ok = await fetch({ url: SETTINGS_URL, method: "GET" });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toMatch(/text\/html/);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await ok.text()).toBe("<html>settings</html>");
    for (const name of ["index.html", "main.cjs", "../x", "settings.js"]) {
      expect((await fetch({ url: `${SETTINGS_ORIGIN}/${name}`, method: "GET" })).status, name).toBe(404);
    }
    expect((await fetch({ url: SETTINGS_URL, method: "POST" })).status).toBe(405);
  });
});
