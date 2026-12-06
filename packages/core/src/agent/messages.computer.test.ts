/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { buildMessages, MAX_COMPUTER_IMAGES } from "./messages";
import type { Step } from "./types";

const result = (callId: string, name: string, withImage: boolean): Step =>
  ({ kind: "tool-result", callId, name, output: `out ${callId}`, status: "completed", ...(withImage ? { image: { mime: "image/jpeg", base64: "QUJD" } } : {}) }) as Step;
const call = (id: string, name: string): Step => ({ kind: "assistant", text: "", calls: [{ id, name, arguments: "{}" }] }) as Step;

describe("computer-use screenshots in the model history", () => {
  const history = (n: number): Step[] => {
    const steps: Step[] = [{ kind: "user", text: "do it" } as Step];
    for (let i = 0; i < n; i++) steps.push(call(`c${i}`, "Computer"), result(`c${i}`, "Computer", true));
    return steps;
  };
  const toolMessages = (steps: Step[]) => buildMessages("system", steps).filter(message => message.role === "tool");
  const hasImage = (message: { content: unknown }) => Array.isArray(message.content) && message.content.some((part: { type: string }) => part.type === "image_url");

  it("keeps only the newest few screenshots, however large the context window is", () => {
    const messages = toolMessages(history(MAX_COMPUTER_IMAGES + 6));
    expect(messages).toHaveLength(MAX_COMPUTER_IMAGES + 6);
    const withImage = messages.map(hasImage);
    expect(withImage.filter(Boolean)).toHaveLength(MAX_COMPUTER_IMAGES);
    // the newest ones carry the images; older results keep their text plus a note
    expect(messages[0].content).toBe("out c0\n[earlier screenshot omitted]");
  });

  it("leaves short runs untouched and shares one image budget between all tools", () => {
    expect(toolMessages(history(MAX_COMPUTER_IMAGES)).every(hasImage)).toBe(true);
    const steps: Step[] = [...history(MAX_COMPUTER_IMAGES + 3), call("r1", "Read"), result("r1", "Read", true)];
    const messages = toolMessages(steps);
    // The newest image is Read's; it takes a slot from the budget, so one more Computer screenshot is dropped
    expect(hasImage(messages[messages.length - 1])).toBe(true);
    expect(messages.filter(hasImage)).toHaveLength(MAX_COMPUTER_IMAGES);
    expect(hasImage(messages[MAX_COMPUTER_IMAGES - 1])).toBe(false);
    expect(String(messages[MAX_COMPUTER_IMAGES - 1].content)).toContain("[earlier screenshot omitted]");
    expect(hasImage(messages[MAX_COMPUTER_IMAGES])).toBe(true);
  });

  it("applies the same rule to browser screenshots and other tool images, with a matching note", () => {
    const steps: Step[] = [{ kind: "user", text: "go" } as Step];
    for (let i = 0; i < MAX_COMPUTER_IMAGES + 2; i++) {
      const name = i % 2 ? "BrowserScreenshot" : "mcp__figma__render";
      steps.push(call(`b${i}`, name), result(`b${i}`, name, true));
    }
    const messages = toolMessages(steps);
    expect(messages.filter(hasImage)).toHaveLength(MAX_COMPUTER_IMAGES);
    expect(String(messages[0].content)).toContain("[earlier image omitted]");
    expect(String(messages[1].content)).toContain("[earlier screenshot omitted]");
  });
});
