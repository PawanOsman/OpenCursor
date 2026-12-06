/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Human wording for Computer tool calls. Pure and DOM/Node-free: used by the approval card detail (host),
// the chat tool card (webview) and the audit log summary.
import type { ComputerToolInput } from "../agent/computer/types";

const pt = (c?: readonly number[]) => Array.isArray(c) && c.length === 2 ? `(${c[0]}, ${c[1]})` : "";

/** Short imperative label, e.g. "Click (412, 300)". Never contains typed text longer than 40 characters. */
export function describeComputerAction(input: Partial<ComputerToolInput> | undefined): string {
  const i = input ?? {};
  const text = typeof i.text === "string" ? i.text : "";
  switch (i.action) {
    case "screenshot": return i.region ? "Screenshot (region)" : i.window ? "Screenshot (window)" : "Screenshot";
    case "zoom": return "Zoom";
    case "cursor_position": return "Cursor position";
    case "mouse_move": return `Move ${pt(i.coordinate)}`.trim();
    case "left_click": return `Click ${pt(i.coordinate)}`.trim();
    case "right_click": return `Right-click ${pt(i.coordinate)}`.trim();
    case "middle_click": return `Middle-click ${pt(i.coordinate)}`.trim();
    case "double_click": return `Double-click ${pt(i.coordinate)}`.trim();
    case "triple_click": return `Triple-click ${pt(i.coordinate)}`.trim();
    case "left_mouse_down": return `Mouse down ${pt(i.coordinate)}`.trim();
    case "left_mouse_up": return `Mouse up ${pt(i.coordinate)}`.trim();
    case "left_click_drag": return `Drag ${pt(i.start_coordinate)} to ${pt(i.coordinate)}`.replace(/\s+/g, " ").trim();
    case "scroll": return `Scroll ${i.scroll_direction ?? "down"} ${i.scroll_amount ?? 3} ${pt(i.coordinate)}`.trim();
    case "type": return `Type ${text.length > 40 ? `${text.length} characters` : JSON.stringify(text)}`;
    case "key": return `Press ${text}`;
    case "hold_key": return `Hold ${text}${typeof i.duration === "number" ? ` ${i.duration}s` : typeof i.duration_ms === "number" ? ` ${i.duration_ms / 1000}s` : ""}`;
    case "wait": return i.until ? `Wait until ${i.until === "change" ? "the screen changes" : "stable"}` : `Wait ${typeof i.duration === "number" ? i.duration : typeof i.duration_ms === "number" ? i.duration_ms / 1000 : 1}s`;
    case "batch": {
      const steps = Array.isArray(i.actions) ? i.actions : [];
      return `Batch (${steps.length}): ${steps.map(step => describeComputerAction(step)).join("; ")}`;
    }
    case "list_displays": return "List displays";
    case "list_windows": return "List windows";
    case "focus_window": return "Focus window";
    case "open_application": return `Open ${i.app ?? "application"}`;
    case "read_clipboard": return "Read clipboard";
    case "uac_respond": return i.answer === "yes" ? "Answer UAC prompt: Yes" : i.answer === "no" ? "Answer UAC prompt: No" : "Answer UAC prompt";
    case "write_clipboard": return `Write clipboard (${text.length} characters)`;
    default: return "Computer";
  }
}
