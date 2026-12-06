/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Window-level glue of the in-app browser that must work while the Browser pane is closed:
//  - the agent starts using the browser -> show the Browser pane (event "reveal");
//  - a page-element chip was clicked in the composer or a message bubble -> open its detail dialog (window event oc:element-detail).
import * as React from "react";
import { getDesktopApi } from "../../../shared/desktopApi";
import { ElementDetailDialog } from "../panes/ElementDetailDialog";
import { ELEMENT_DETAIL_EVENT, FOCUS_TAB_EVENT } from "../elementEvents";
import type { PaneId } from "../types";


export function BrowserBridge({ controller }: { controller: { open(id: PaneId): void } }) {
  const [elementId, setElementId] = React.useState<string>();
  const open = React.useRef(controller.open);
  open.current = controller.open;

  React.useEffect(() => getDesktopApi()?.browser?.onEvent(event => { if (event.type === "reveal") open.current("browser"); }), []);
  React.useEffect(() => {
    const handler = (event: Event) => { const id = (event as CustomEvent<{ id?: unknown }>).detail?.id; if (typeof id === "string") setElementId(id); };
    window.addEventListener(ELEMENT_DETAIL_EVENT, handler);
    return () => window.removeEventListener(ELEMENT_DETAIL_EVENT, handler);
  }, []);

  if (!elementId) return null;
  return <ElementDetailDialog elementId={elementId} onClose={() => setElementId(undefined)}
    onFocusTab={tabId => { open.current("browser"); setElementId(undefined); setTimeout(() => window.dispatchEvent(new CustomEvent(FOCUS_TAB_EVENT, { detail: { tabId } })), 50); }} />;
}
