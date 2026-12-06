/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "../../shared/icons";
import { usePresence } from "../../shared/usePresence";

interface MenuAction { id: string; label: string; icon: IconName; run(): void }

const ROW_HEIGHT = 36;
const MENU_PADDING = 12;
const MENU_WIDTH = 220;
const TRIGGER_GAP = 6;

interface AttachmentMenuProps {
  onFiles: (imagesOnly: boolean) => void;
  /** Starts an @ mention at the caret. Offered only when given. */
  onMention?: () => void;
  /** Starts a /command; give it only while the composer is empty, the only place a command can start. */
  onCommand?: () => void;
}

export function AttachmentMenu({ onFiles, onMention, onCommand }: AttachmentMenuProps) {
  const id = React.useId();
  const trigger = React.useRef<HTMLButtonElement>(null);
  const surface = React.useRef<HTMLDivElement>(null);
  const items = React.useRef<(HTMLButtonElement | null)[]>([]);
  const extras = !!(onMention || onCommand);
  const actions: MenuAction[] = [
    { id: "files", label: "Attach files", icon: "file", run: () => onFiles(false) },
    { id: "images", label: "Attach images", icon: "image", run: () => onFiles(true) },
    ...(onMention ? [{ id: "mention", label: "Mention a file or folder", icon: "at" as const, run: onMention }] : []),
    ...(onCommand ? [{ id: "command", label: "Slash commands", icon: "terminal" as const, run: onCommand }] : []),
  ];
  const count = actions.length;
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const initialFocus = React.useRef(0);
  const { present, exiting } = usePresence(open);
  const [position, setPosition] = React.useState<React.CSSProperties & { side?: "top" | "bottom" }>({ left: 8, bottom: 8, visibility: "hidden" });

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };
  const show = (index = 0) => {
    initialFocus.current = index;
    setActive(index);
    setOpen(true);
  };
  const focusItem = (index: number) => {
    setActive(index);
    items.current[index]?.focus({ preventScroll: true });
  };

  React.useLayoutEffect(() => {
    if (!present) return;
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      if (!anchor) return;
      const margin = 8;
      const width = Math.min(MENU_WIDTH, Math.max(0, window.innerWidth - margin * 2));
      const height = count * ROW_HEIGHT + MENU_PADDING;
      const left = Math.max(margin, Math.min(anchor.left, window.innerWidth - width - margin));
      // Above the button like the other composer menus; below it only when there is no room above.
      const above = anchor.top - margin >= height + TRIGGER_GAP || window.innerHeight - anchor.bottom - margin < height + TRIGGER_GAP;
      setPosition(above
        ? { left, bottom: window.innerHeight - anchor.top + TRIGGER_GAP, visibility: "visible", width, maxHeight: Math.max(0, anchor.top - margin - TRIGGER_GAP), side: "top" }
        : { left, top: anchor.bottom + TRIGGER_GAP, visibility: "visible", width, maxHeight: Math.max(0, window.innerHeight - anchor.bottom - margin - TRIGGER_GAP), side: "bottom" });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(place);
    if (trigger.current) observer?.observe(trigger.current);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      observer?.disconnect();
    };
  }, [present, count]);

  React.useLayoutEffect(() => {
    if (open) items.current[initialFocus.current]?.focus({ preventScroll: true });
  }, [open, present]);

  React.useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      const target = event.target as Node | null;
      if (!target || trigger.current?.contains(target) || surface.current?.contains(target)) return;
      close();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); close(true);
    } else if (event.key === "Tab") {
      // Move the browser's normal tab sequence back to the trigger's position in the composer.
      close(true);
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      const index = event.key === "Home" ? 0 : event.key === "End" ? count - 1 : (active + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
      focusItem(index);
    }
  };
  const choose = (action: MenuAction) => {
    if (!open) return;
    // The menu closes first so a pick that moves focus (a mention, a command) is not undone by restoring it to the trigger.
    const moves = action.id === "mention" || action.id === "command";
    try { if (!moves) action.run(); } finally { close(!moves); }
    if (moves) action.run();
  };

  return <>
    <button ref={trigger} type="button" className="attach-btn" aria-label={extras ? "Add to message" : "Attach images or files"} title={extras ? "Add to message" : "Attach images or files"}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => { if (open) close(true); else show(); }}
      onKeyDown={event => {
        if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          event.preventDefault(); event.stopPropagation(); show(event.key === "ArrowUp" ? 1 : 0);
        } else onKeyDown(event);
      }}>
      <Icon name="plus" size={18} />
    </button>
    {present && createPortal(<div ref={surface} id={id} className="attachment-menu" role="menu" aria-label={extras ? "Add to message options" : "Attachment options"}
      data-state={exiting ? "closing" : "open"} data-side={position.side ?? "top"}
      inert={exiting || undefined} aria-hidden={exiting || undefined}
      style={{ left: position.left, top: position.top, bottom: position.bottom, width: position.width, maxHeight: position.maxHeight, visibility: position.visibility, pointerEvents: exiting ? "none" : undefined }} onKeyDown={onKeyDown}>
      {actions.map((action, index) => (
        <button key={action.id} ref={element => { items.current[index] = element; }} className="attachment-menu-item" type="button" role="menuitem"
          tabIndex={open && active === index ? 0 : -1} onFocus={() => setActive(index)} onClick={() => choose(action)}>
          <Icon name={action.icon} size={16} /><span>{action.label}</span>
        </button>
      ))}
    </div>, document.body)}
  </>;
}
