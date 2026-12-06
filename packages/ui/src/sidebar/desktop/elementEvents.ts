/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Window events of the page-element chips. Kept dependency-free: the composer and message bubbles import it, and the
// VS Code webview (which has no browser pane) must not pull the dialog in.
export const ELEMENT_DETAIL_EVENT = "oc:element-detail";
export const FOCUS_TAB_EVENT = "oc:browser-focus-tab";
export function openElementDetail(id: string): void { window.dispatchEvent(new CustomEvent(ELEMENT_DETAIL_EVENT, { detail: { id } })); }
