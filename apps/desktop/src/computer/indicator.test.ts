/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: class {}, screen: {} }));
const { indicatorHtml, INDICATOR_TITLE, STOP_URL } = await import("./indicator");

describe("indicatorHtml", () => {
  it("is a script-free page with the product wording, the activity label and the Stop link", () => {
    const html = indicatorHtml("Clicked (412, 300)");
    expect(html).toContain(INDICATOR_TITLE);
    expect(html).toContain("Clicked (412, 300)");
    expect(html).toContain(`href="${STOP_URL}"`);
    expect(html).toContain("script-src 'none'");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("prefers-reduced-motion");
  });
  it("escapes the label so activity text can never inject markup", () => {
    const html = indicatorHtml("<img src=x onerror=alert(1)> & \"q\" 'a'");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot; &#39;a&#39;");
  });
});
