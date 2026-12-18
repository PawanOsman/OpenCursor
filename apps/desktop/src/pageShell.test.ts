/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The page shell (index.html) and the build script agree on the files that load after the first paint, and the page's policy
// lets them load: scripts and fonts from the app's own files only, nothing inline, nothing evaluated.
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const html = fs.readFileSync(path.join(here, "index.html"), "utf8");
const build = fs.readFileSync(path.join(here, "..", "build.cjs"), "utf8");
const vendor = fs.readFileSync(path.join(here, "..", "..", "vscode", "esbuild-options.cjs"), "utf8");

const policy = new Map((/http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? "").split(";").map(part => part.trim().split(/\s+/)).map(([name, ...values]) => [name, values] as const));
const lazy = [...html.matchAll(/data-lazy-([a-z-]+)="([^"]+)"/g)].map(match => ({ key: match[1], file: match[2] }));

describe("desktop page shell", () => {
  it("runs scripts from the app's own files only", () => {
    expect(policy.get("script-src")).toEqual(["'self'"]);
    expect(policy.get("default-src")).toEqual(["'none'"]);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html).not.toMatch(/\son[a-z]+=/i);
  });

  it("may load the font files that sit beside the stylesheet", () => {
    expect(policy.get("font-src")).toEqual(["'self'", "data:"]);
    // The page build emits them as files with their own names; only the on-demand KaTeX stylesheet and the settings page inline fonts.
    expect(build).toMatch(/entryPoints: \{ renderer: 'src\/renderer\.tsx' \}[^\n]*loader: FILE_FONTS, assetNames: '\[name\]'/);
    expect(build).toContain("const FILE_FONTS = { '.woff2': 'file'");
  });

  it("names every on-demand file with a fixed name the web server's file filter accepts, and the build produces it", () => {
    expect(lazy.map(item => item.key).sort()).toEqual(["katex", "katex-css", "mermaid", "xterm"]);
    for (const { file } of lazy) {
      // Same shape as ASSET in src/web/webServer.ts: a bare file name, no folder, no hash needed.
      expect(file).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(js|css)$/);
      const entry = `'${file.replace(/\.(js|css)$/, "")}'`;
      expect(build.includes(entry) || vendor.includes(entry)).toBe(true);
    }
  });

  it("keeps xterm.js out of the start-up script: the page build swaps it for the loader, and it is built as its own file", () => {
    expect(html).toContain('data-lazy-xterm="lazy-xterm.js"');
    expect(build).toMatch(/entryPoints: \{ renderer: 'src\/renderer\.tsx' \}[^\n]*__OC_LAZY_XTERM__: 'true'/);
    expect(build).toMatch(/'lazy-xterm': '[^']*lazyXterm\.ts' \}, globalName: '__ocXterm'/);
    // Classic scripts only: an ES-module chunk would need type="module", which file:// pages cannot import across files.
    expect(build).not.toMatch(/splitting:\s*true/);
  });
});
