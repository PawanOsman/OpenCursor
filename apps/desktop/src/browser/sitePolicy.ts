/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Per-site toggles and permissions (pure): defaults plus the first matching rule's overrides.
import { matchesPattern } from "@opencursor/core/agent/browser/domainMatch";
import { PERMISSION_NAMES, type BrowserSettings, type PermissionMode, type PermissionName } from "./settings";

export interface ResolvedSite { javascript: boolean; images: boolean; popups: "block" | "userGesture" | "allow"; permissions: Record<PermissionName, PermissionMode> }

export function resolveSite(settings: BrowserSettings["site"], url: string): ResolvedSite {
  const out: ResolvedSite = { javascript: settings.defaults.javascript, images: settings.defaults.images, popups: settings.defaults.popups, permissions: { ...settings.defaults.permissions } };
  for (const rule of settings.rules) {
    if (!matchesPattern(rule.pattern, url)) continue;
    if (rule.javascript !== undefined) out.javascript = rule.javascript;
    if (rule.images !== undefined) out.images = rule.images;
    if (rule.popups !== undefined) out.popups = rule.popups;
    for (const n of PERMISSION_NAMES) { const m = rule.permissions?.[n]; if (m) out.permissions[n] = m; }
  }
  return out;
}

/** Electron permission request names -> our permission names (undefined = always denied). */
export function permissionName(electronName: string, details?: { mediaTypes?: readonly string[] }): PermissionName[] | undefined {
  switch (electronName) {
    case "geolocation": return ["geolocation"];
    case "notifications": return ["notifications"];
    case "media": {
      const types = details?.mediaTypes ?? ["video", "audio"];
      const out: PermissionName[] = [];
      if (types.includes("video")) out.push("camera");
      if (types.includes("audio")) out.push("microphone");
      return out.length ? out : ["camera", "microphone"];
    }
    case "clipboard-read": return ["clipboardRead"];
    case "fullscreen": return ["fullscreen"];
    case "midi": case "midiSysex": return ["midi"];
    case "pointerLock": return ["pointerLock"];
    default: return undefined;
  }
}

/** Combines the modes of several permissions: any block blocks, any ask asks. */
export function combineModes(modes: readonly PermissionMode[]): PermissionMode {
  if (modes.includes("block")) return "block";
  if (modes.includes("ask")) return "ask";
  return "allow";
}
