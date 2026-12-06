/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Context-window ring in the title row; click shows the token numbers (the old inspector's Context card).
import * as React from "react";
import { createPortal } from "react-dom";
import { useOverlayLock } from "../overlay";

const R = 7;
const C = 2 * Math.PI * R;

export function ContextMeter({ usedTokens, contextTotal }: { usedTokens: number; contextTotal: number }) {
  const [open, setOpen] = React.useState(false);
  const button = React.useRef<HTMLButtonElement>(null);
  const pop = React.useRef<HTMLDivElement>(null);
  const [pos, setPos] = React.useState<{ left: number; top: number }>();
  useOverlayLock(open);
  const pct = contextTotal > 0 ? Math.min(100, Math.round((usedTokens / contextTotal) * 100)) : 0;

  React.useLayoutEffect(() => {
    const a = button.current, el = pop.current;
    if (!open || !a || !el) return;
    const r = a.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(r.right - el.offsetWidth, innerWidth - el.offsetWidth - 8)), top: r.bottom + 6 });
  }, [open]);
  React.useEffect(() => {
    if (!open) return;
    const down = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!pop.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); button.current?.focus(); } };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down, true); document.removeEventListener("keydown", key); };
  }, [open]);

  return (
    <>
      <button ref={button} className="dk-ctx" aria-label={`${pct}% of the context window used`} aria-expanded={open} title="Context window"
        onClick={() => { setPos(undefined); setOpen(value => !value); }}>
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r={R} fill="none" stroke="var(--surface-3)" strokeWidth="2" />
          <circle cx="9" cy="9" r={R} fill="none" stroke={pct >= 90 ? "var(--error)" : pct >= 75 ? "var(--warn)" : "var(--accent)"} strokeWidth="2" strokeLinecap="round"
            strokeDasharray={`${(C * pct) / 100} ${C}`} transform="rotate(-90 9 9)" />
        </svg>
        <span>{pct}%</span>
      </button>
      {open && createPortal(
        <div ref={pop} className="dk-pop dk-ctx-pop" role="dialog" aria-label="Context window" style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? "visible" : "hidden" }}>
          <div className="dk-pop-title">Context window</div>
          <div className="dk-bar"><span style={{ width: `${pct}%` }} /></div>
          <div className="dk-muted">{Math.round(usedTokens / 100) / 10}k of {Math.round(contextTotal / 1000)}k tokens ({pct}%)</div>
        </div>,
        document.body,
      )}
    </>
  );
}
