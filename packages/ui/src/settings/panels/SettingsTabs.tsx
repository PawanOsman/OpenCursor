/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";

export interface SettingsTab<T extends string> { id: T; label: string }

/**
 * The in-page tab strip for settings panels: a segmented control that scrolls sideways when it does not fit,
 * fading at an edge that has more tabs past it. Arrow keys, Home and End move between tabs (roving focus,
 * as the WAI-ARIA tabs pattern asks). Pass `idPrefix` and `panelId` to tie the tabs to their panel, or `panelPrefix`
 * when every tab has a panel of its own (`<panelPrefix>-<tab id>`).
 */
export function SettingsTabs<T extends string>({ tabs, value, onChange, label, className, idPrefix, panelId, panelPrefix }: {
  tabs: readonly SettingsTab<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  className?: string;
  idPrefix?: string;
  panelId?: string;
  panelPrefix?: string;
}) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const stripRef = React.useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = React.useState<{ start: boolean; end: boolean }>({ start: false, end: false });

  const measure = React.useCallback(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const start = strip.scrollLeft > 1;
    const end = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
    setOverflow((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);
  React.useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : undefined;
    observer?.observe(strip);
    return () => observer?.disconnect();
  }, [measure]);

  // Keep the chosen tab in view when the strip scrolls sideways. Only the strip moves, never the page.
  React.useEffect(() => {
    const strip = stripRef.current;
    const tab = refs.current[tabs.findIndex((item) => item.id === value)];
    if (!strip || !tab) return;
    if (tab.offsetLeft < strip.scrollLeft) strip.scrollLeft = tab.offsetLeft - 4;
    else if (tab.offsetLeft + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = tab.offsetLeft + tab.offsetWidth - strip.clientWidth + 4;
    measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const onKey = (event: React.KeyboardEvent, index: number) => {
    const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!delta && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + delta + tabs.length) % tabs.length;
    onChange(tabs[next].id);
    refs.current[next]?.focus();
  };
  return (
    <div ref={stripRef} className={"sub-tabs" + (className ? " " + className : "")} role="tablist" aria-label={label}
      data-fade-start={overflow.start || undefined} data-fade-end={overflow.end || undefined} onScroll={measure}>
      {tabs.map((tab, index) => (
        <button key={tab.id} ref={(el) => { refs.current[index] = el; }} type="button" role="tab"
          id={idPrefix ? `${idPrefix}-${tab.id}` : undefined} aria-controls={panelPrefix ? `${panelPrefix}-${tab.id}` : panelId}
          aria-selected={tab.id === value} tabIndex={tab.id === value ? 0 : -1}
          className={"sub-tab" + (tab.id === value ? " active" : "")}
          onClick={() => onChange(tab.id)} onKeyDown={(event) => onKey(event, index)}>
          {tab.label}
        </button>
      ))}
    </div>
  );
}
