/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Settings as a modal dialog over the main window. The settings page (the same React app the VS Code tab
// uses) runs in an iframe of its own origin (the desktop app serves it from the oc-settings: scheme, so it cannot reach the
// privileged chat window through parent.document or parent.desktop); this component relays its postMessage traffic to the core
// SettingsPanel through window.desktop.settings, a channel separate from the chat's.
import * as React from "react";
import { DESKTOP_LIMITS, getDesktopApi, type DesktopSettingsApi } from "../../../shared/desktopApi";
import { Icon } from "../../../shared/icons";
import { usePresence } from "../../../shared/usePresence";
import { useOverlayLock } from "../overlay";
import { useSettingsModal } from "./useSettingsModal";
import { isDark, onSchemeChange } from "../../../shared/colorScheme";

/** The desktop app loads the chat from file:, so the dialog frame must come from the separate oc-settings: origin; previews use a relative page. */
export function frameSource(protocol: string | undefined): string {
  return protocol === "file:" ? "oc-settings://app/settings.html" : "settings.html";
}
const FRAME_SRC = frameSource(typeof location !== "undefined" ? location.protocol : undefined);
/** The app used from a browser (Remote access): settings.html comes from the same server as the chat, so the frame gets an
 * opaque origin instead (no allow-same-origin) and still cannot reach the chat page. Either way the frame is another origin, so
 * writing to the clipboard (Copy buttons for tokens and links) needs allow="clipboard-write". */
const WEB_VIEW = !!getDesktopApi()?.web;
export const FRAME_SANDBOX = WEB_VIEW ? "allow-scripts allow-forms" : "allow-scripts allow-same-origin allow-forms";
const LOAD_TIMEOUT_MS = 10_000;
const MAX_QUEUE = 200;
const EXIT_MS = 160;

type Envelope = { __oc?: unknown; message?: unknown };

/** A settings UI message the dialog is willing to forward to the host. */
export function isRelayable(message: unknown): message is { type: string } {
  if (!message || typeof message !== "object" || Array.isArray(message)) return false;
  const type = (message as { type?: unknown }).type;
  if (typeof type !== "string" || type.length < 1 || type.length > 64) return false;
  try { return JSON.stringify(message).length <= DESKTOP_LIMITS.settingsMessageBytes; } catch { return false; }
}

/** Bounded outbound queue; a newer `navigate` replaces an older one. */
export function enqueue(queue: unknown[], message: unknown): unknown[] {
  const isNavigate = (item: unknown) => (item as { type?: unknown } | null)?.type === "navigate";
  const next = isNavigate(message) ? queue.filter(item => !isNavigate(item)) : queue.slice();
  next.push(message);
  return next.length > MAX_QUEUE ? next.slice(next.length - MAX_QUEUE) : next;
}

function SettingsDialog({ api, exiting, focusTick, onClose }: { api: DesktopSettingsApi; exiting: boolean; focusTick: number; onClose(): void }) {
  const frame = React.useRef<HTMLIFrameElement>(null);
  const closeButton = React.useRef<HTMLButtonElement>(null);
  const ready = React.useRef(false);
  const queue = React.useRef<unknown[]>([]);
  const opener = React.useRef<HTMLElement | null>(typeof document === "undefined" ? null : document.activeElement as HTMLElement | null);
  const restored = React.useRef(false);
  const overlay = React.useRef<HTMLDivElement>(null);
  const card = React.useRef<HTMLDivElement>(null);
  const [failed, setFailed] = React.useState(false);

  const toFrame = React.useCallback((message: unknown) => { frame.current?.contentWindow?.postMessage(message, "*"); }, []);
  // The frame is another origin: it learns light/dark from here, now and whenever it changes.
  React.useEffect(() => onSchemeChange(dark => { if (ready.current) toFrame({ __oc: "scheme", dark }); }), [toFrame]);

  const restoreFocus = React.useCallback(() => {
    if (restored.current) return;
    restored.current = true;
    const previous = opener.current;
    const target = previous && document.contains(previous) && previous !== document.body ? previous : document.querySelector<HTMLElement>('[data-dk="settings"]');
    target?.focus({ preventScroll: true });
  }, []);
  React.useEffect(() => { if (exiting) restoreFocus(); }, [exiting, restoreFocus]);
  React.useEffect(() => restoreFocus, [restoreFocus]);

  // Core -> settings page: held back until the page announces itself.
  React.useEffect(() => api.onMessage(message => {
    if (ready.current) toFrame(message);
    else queue.current = enqueue(queue.current, message);
  }), [api, toFrame]);

  // Settings page -> core: only what the frame itself sent, validated and bounded.
  React.useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target) return;
      const data = event.data as Envelope | null;
      if (!data || typeof data !== "object") return;
      if (data.__oc === "settings") { if (isRelayable(data.message)) api.post(data.message); }
      else if (data.__oc === "ready") {
        ready.current = true;
        setFailed(false);
        const pending = queue.current; queue.current = [];
        for (const message of pending) toFrame(message);
        toFrame({ __oc: "scheme", dark: isDark() });
        toFrame({ __oc: "focus", edge: "first" });
      } else if (data.__oc === "escape" || data.__oc === "close") onClose();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [api, onClose, toFrame]);

  React.useEffect(() => { frame.current?.focus(); }, [focusTick]);

  // Esc closes the dialog even when focus is on non-focusable chrome (the title, the card padding) or on the page behind.
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Focus never reaches the chat behind the dialog: the rest of the window is inert while open, and a stray focus is pulled back.
  React.useEffect(() => {
    if (exiting) return;
    const root = overlay.current;
    const behind = Array.from(root?.parentElement?.children ?? []).filter((el): el is HTMLElement => el !== root && el instanceof HTMLElement && !el.hasAttribute("inert") && !el.hasAttribute("data-host-prompt"));
    behind.forEach(el => el.setAttribute("inert", ""));
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null;
      // A host prompt (input box, viewer, confirmation) opens above the dialog and keeps the keyboard.
      if (target && root && !root.contains(target) && !(target instanceof Element && target.closest("[data-host-prompt]"))) (frame.current ?? closeButton.current)?.focus();
    };
    document.addEventListener("focusin", onFocusIn);
    return () => { document.removeEventListener("focusin", onFocusIn); behind.forEach(el => el.removeAttribute("inert")); };
  }, [exiting]);

  // A frame that never announces itself (blocked or missing page) leaves a visible message instead of a blank dialog.
  React.useEffect(() => {
    const timer = window.setTimeout(() => { if (!ready.current) setFailed(true); }, LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div ref={overlay} className="modal-overlay dk-settings-overlay" data-state={exiting ? "closing" : undefined}
      onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}
      // Without this the default mousedown handling blurs to <body> right after focus was restored to the opener.
      onMouseDown={event => { if (event.target === event.currentTarget) event.preventDefault(); }}>
      <div ref={card} tabIndex={-1} className="modal-card dk-settings-card" role="dialog" aria-modal="true" aria-label="Settings"
        onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented) { event.stopPropagation(); onClose(); } }}>
        <span className="dk-sr-sentinel" tabIndex={0} role="group" aria-label="Start of settings dialog" data-edge="start" onFocus={() => toFrame({ __oc: "focus", edge: "last" })} />
        <div className="dk-settings-head">
          <span className="dk-settings-title">Settings</span>
          <button ref={closeButton} type="button" className="dk-icon-btn" aria-label="Close settings" title="Close (Esc)" onClick={onClose}><Icon name="close" size={15} /></button>
        </div>
        <iframe ref={frame} className="dk-settings-frame" title="Settings" src={FRAME_SRC} sandbox={FRAME_SANDBOX} allow="clipboard-write" referrerPolicy="no-referrer" />
        {failed && <div className="dk-settings-fail" role="alert">The settings page did not load. Close this dialog and open Settings again.</div>}
        <span className="dk-sr-sentinel" tabIndex={0} role="group" aria-label="End of settings dialog" data-edge="end" onFocus={() => closeButton.current?.focus()} />
      </div>
    </div>
  );
}

export function SettingsModal({ api = getDesktopApi()?.settings }: { api?: DesktopSettingsApi }) {
  const { open, session, focusTick, close } = useSettingsModal(api);
  const { present, exiting } = usePresence(open, EXIT_MS);
  useOverlayLock(present);
  if (!api || !present) return null;
  return <SettingsDialog key={session} api={api} exiting={exiting} focusTick={focusTick} onClose={close} />;
}
