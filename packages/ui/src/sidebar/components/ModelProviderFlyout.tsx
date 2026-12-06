/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Desktop-only enhancement of the model picker: with many models the provider groups collapse into rows
// ("Provider  3 models  >") whose models open as a flyout next to the picker. Searching flattens the list again,
// so every model stays reachable. The flyout carries `.model-picker`, so the native browser view hides under it
// exactly like it does for the picker itself (see desktop/overlay.ts).
import * as React from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../shared/icons";
import { placeFlyout, type FlyoutPlacement } from "../desktop/menu/menuGeometry";

export const GROUP_MIN_PROVIDERS = 3;
export const GROUP_MIN_MODELS = 12;
export const HOVER_OPEN_MS = 120;

/** Provider rows only on a roomy pointer device; narrow windows and touch keep the plain grouped list. */
export function roomyPointer(): boolean {
  try { return !window.matchMedia("(max-width: 560px), (pointer: coarse)").matches; } catch { return true; }
}

export function shouldGroupProviders(opts: { desktop: boolean; query: string; providers: number; models: number; roomy: boolean }): boolean {
  return opts.desktop && opts.roomy && !opts.query.trim() && opts.providers >= GROUP_MIN_PROVIDERS && opts.models > GROUP_MIN_MODELS;
}

const modelRows = (root: HTMLElement | null) => [...(root?.querySelectorAll<HTMLElement>(".model-item[role=button], .model-item[role=option]") ?? [])];

export function ProviderRow({ providerKey, name, count, hint, expanded, flyoutId, onOpen, onHover, onLeave, onCollapse }: {
  /** Stable provider id (two providers may share a display name); defaults to the name. */
  providerKey?: string;
  name: string; count: number; hint?: string; expanded: boolean; flyoutId: string;
  onOpen(focusFirst: boolean): void; onHover(): void; onLeave(): void; onCollapse(): void;
}) {
  return (
    <div className={"model-item mp-provider" + (expanded ? " open" : "")} role="button" tabIndex={0} data-provider={providerKey ?? name}
      aria-haspopup="true" aria-expanded={expanded} aria-controls={expanded ? flyoutId : undefined} aria-label={`${name}, ${count} model${count === 1 ? "" : "s"}`}
      onPointerEnter={event => { if (event.pointerType !== "touch") onHover(); }} onPointerLeave={onLeave}
      onClick={() => onOpen(false)}
      onKeyDown={event => {
        if (event.target !== event.currentTarget) return;
        // Esc with the flyout open closes just the flyout; with it closed the picker's own Escape handling runs.
        if (event.key === "Escape" && expanded) { event.preventDefault(); event.stopPropagation(); onCollapse(); return; }
        if (event.key === "Enter" || event.key === " " || event.key === "ArrowRight") { event.preventDefault(); event.stopPropagation(); onOpen(true); return; }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const rows = modelRows(event.currentTarget.parentElement), at = rows.indexOf(event.currentTarget);
          const next = rows[(at + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length];
          if (next) { event.preventDefault(); next.focus({ preventScroll: true }); }
        }
      }}>
      <span className="model-item-name">{name}</span>
      <span className="model-item-sum">{hint ?? `${count} model${count === 1 ? "" : "s"}`}</span>
      <Icon name="chevR" className="mp-provider-chev" />
    </div>
  );
}

export function ProviderFlyout({ id, provider, pickerRef, focusFirst, label, onClose, onEnter, onLeave, children }: {
  id: string; provider: string; pickerRef: React.RefObject<HTMLElement | null>; focusFirst: boolean; label: string;
  /** `refocus` puts focus back on the provider row (keyboard close). */
  onClose(refocus: boolean): void; onEnter(): void; onLeave(): void; children: React.ReactNode;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = React.useState<FlyoutPlacement | null>(null);
  const rowFor = () => [...(pickerRef.current?.querySelectorAll<HTMLElement>("[data-provider]") ?? [])].find(el => el.dataset.provider === provider) ?? null;
  React.useLayoutEffect(() => {
    const place = () => {
      const el = ref.current, picker = pickerRef.current, row = rowFor();
      if (!el || !picker || !row) return;
      const box = (r: DOMRect) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
      const next = placeFlyout(box(row.getBoundingClientRect()), box(picker.getBoundingClientRect()), { width: el.offsetWidth, height: Math.max(el.offsetHeight, el.scrollHeight) }, { width: innerWidth, height: innerHeight });
      setPlacement(previous => previous && previous.left === next.left && previous.top === next.top && previous.maxHeight === next.maxHeight ? previous : next);
    };
    place();
    // The picker re-anchors itself on resize in its own handler; wait a frame so the flyout reads the settled rect.
    let frame = 0;
    const onResize = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); };
    // Scrolling the provider list (or any ancestor) moves the row the flyout points at.
    addEventListener("resize", onResize);
    addEventListener("scroll", place, true);
    return () => { cancelAnimationFrame(frame); removeEventListener("resize", onResize); removeEventListener("scroll", place, true); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);
  React.useEffect(() => { if (placement && focusFirst) modelRows(ref.current)[0]?.focus({ preventScroll: true }); }, [!!placement]); // eslint-disable-line react-hooks/exhaustive-deps
  return createPortal(
    <div ref={ref} id={id} role="group" aria-label={label} className="model-picker model-flyout" data-side={placement?.side ?? "right"}
      style={{ left: placement?.left ?? 0, top: placement?.top ?? 0, visibility: placement ? "visible" : "hidden", "--mp-max-h": `${placement?.maxHeight ?? 340}px` } as React.CSSProperties}
      onPointerEnter={onEnter} onPointerLeave={onLeave}
      onKeyDown={event => {
        const onRow = (event.target as HTMLElement).classList.contains("model-item");
        if (event.key === "Escape" || (event.key === "ArrowLeft" && onRow)) { event.preventDefault(); event.stopPropagation(); onClose(true); return; }
        if ((event.key === "ArrowDown" || event.key === "ArrowUp") && onRow) {
          event.preventDefault();
          const rows = modelRows(ref.current), at = rows.indexOf(event.target as HTMLElement);
          rows[(at + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length]?.focus({ preventScroll: true });
        }
      }}>
      <div className="model-picker-view"><div className="mp-body" role="listbox" aria-label={label}>{children}</div></div>
    </div>,
    document.body,
  );
}
