/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Terminal pane: tabs of real PTYs (main process, ConPTY on Windows) rendered by
// xterm.js. Closing the pane keeps the shells alive (they are re-attached when it
// opens again); closing a tab or restarting kills the process.
import * as React from "react";
import { isRemoteRef } from "@opencursor/core/remote/ref";
import { Icon } from "../../../shared/icons";
import { errorText, getDesktopApi, type TerminalInfo, type TerminalProfileInfo } from "../../../shared/desktopApi";
import { DkMenu, type DkMenuItem } from "../Menu";
import { PaneHeader } from "../dock/PaneHeader";
import { usePersistedState } from "../storage";
import type { PaneProps } from "../types";
import { baseName } from "./pathUtils";
import { NoFolderNotice } from "./NoFolderNotice";
import { TabStrip, type StripTab } from "./BrowserTabs";
import { claimRequest, isFreshRequest } from "./requests";
import { TerminalView, type TerminalViewHandle } from "./TerminalView";
import {
  DEFAULT_TERMINAL_SETTINGS, initialTerminalTabs, isTerminalSettings, samePath, SCROLLBACK_CHOICES, terminalInput, terminalTabsReducer, type CursorStyle,
} from "./terminalModel";
import { preloadXterm } from "./xtermLoader";

type Menu = "profiles" | "settings" | null;

export function TerminalPane({ root, expanded, visible, onExpand, onClose, request }: PaneProps) {
  const api = getDesktopApi();
  const [tabsState, dispatch] = React.useReducer(terminalTabsReducer, initialTerminalTabs);
  const [settings, setSettings] = usePersistedState("terminal", DEFAULT_TERMINAL_SETTINGS, isTerminalSettings);
  const [profiles, setProfiles] = React.useState<TerminalProfileInfo[]>([]);
  const [elevated, setElevated] = React.useState(false);
  const [booting, setBooting] = React.useState(!!api?.terminal);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const [menu, setMenu] = React.useState<Menu>(null);
  const profilesButton = React.useRef<HTMLButtonElement>(null);
  const settingsButton = React.useRef<HTMLButtonElement>(null);
  const handles = React.useRef(new Map<string, TerminalViewHandle>());
  const mounted = React.useRef(false);
  const booted = React.useRef<Promise<void> | null>(null);
  const creating = React.useRef(false);
  const latest = React.useRef({ tabsState, root, settings });
  latest.current = { tabsState, root, settings };

  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // xterm.js is a separate file (not in the page's start-up script). Fetch it while the shells are being listed, so the first
  // view can attach at once; a failure here is reported, with a retry, by the view that needs it.
  React.useEffect(() => {
    if (getDesktopApi()?.terminal) preloadXterm();
  }, []);

  const create = React.useCallback(async (profile?: string, hostId?: string): Promise<string | undefined> => {
    const terminal = getDesktopApi()?.terminal;
    const { root: cwd, settings: current } = latest.current;
    if (!terminal || (!cwd && !hostId) || creating.current) return;
    creating.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const info = await terminal.create(hostId ? { hostId, cols: 80, rows: 24 } : { root: cwd, profile: profile ?? current.profile, cols: 80, rows: 24 });
      if (mounted.current) dispatch({ type: "add", info });
      return info.id;
    } catch (error) {
      if (mounted.current) setFailure(errorText(error));
    } finally {
      creating.current = false;
      if (mounted.current) setBusy(false);
    }
    return undefined;
  }, []);
  const createRef = React.useRef(create);
  createRef.current = create;

  // Boot: re-attach the shells that survived a previous pane, else start one.
  React.useEffect(() => {
    const terminal = api?.terminal;
    if (!terminal || booted.current) return;
    const wantsNew = isFreshRequest("terminal", request);
    booted.current = (async () => {
      try {
        const [infos, list] = await Promise.all([terminal.list(), terminal.profiles().catch((): TerminalProfileInfo[] => [])]);
        if (!mounted.current) return;
        setProfiles(list);
        dispatch({ type: "init", infos: infos as TerminalInfo[] });
        setBooting(false);
        if (!infos.length && !wantsNew && latest.current.root) await createRef.current();
      } catch (error) {
        if (mounted.current) { setFailure(errorText(error)); setBooting(false); }
      }
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    if (!api) return;
    api.state().then(state => { if (mounted.current) setElevated(!!state.elevated); }, () => {});
    return api.terminal.onExit(event => dispatch({ type: "exited", id: event.id, exitCode: event.exitCode }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "Open a terminal" requested by another pane or the title row.
  React.useEffect(() => {
    if (!claimRequest("terminal", request)) return;
    const arg = request?.arg.kind === "terminal" ? request.arg : undefined;
    void (booted.current ?? Promise.resolve()).then(async () => {
      const id = await createRef.current(undefined, arg?.hostId);
      // The shell queues what is typed before its prompt is ready, so the command can be sent at once.
      if (id && arg?.command) getDesktopApi()?.terminal.write(id, terminalInput(arg.command, arg.cwd, arg.shell));
    });
  }, [request]);

  const closeTab = React.useCallback((id: string) => {
    const terminal = getDesktopApi()?.terminal;
    const remaining = latest.current.tabsState.tabs.filter(tab => tab.id !== id).length;
    dispatch({ type: "remove", id });
    void terminal?.kill(id).catch(() => {});
    if (!remaining) onClose();
  }, [onClose]);

  const restart = React.useCallback(async (id: string) => {
    const terminal = getDesktopApi()?.terminal;
    const { tabsState: current, root: cwd, settings: currentSettings } = latest.current;
    const tab = current.tabs.find(item => item.id === id);
    // A host terminal restarts on the same host; a folder terminal restarts in the current folder (decided by the tab, not by the workspace).
    const hostId = tab?.hostId;
    if (!terminal || !tab || (!cwd && !hostId) || creating.current) return;
    creating.current = true;
    setFailure(null);
    try {
      await terminal.kill(id).catch(() => {});
      const info = await terminal.create(hostId ? { hostId, cols: 80, rows: 24 } : { root: cwd, profile: (tab.profile.startsWith("ssh:") && !isRemoteRef(cwd ?? "") ? undefined : tab.profile) || currentSettings.profile, cols: 80, rows: 24 });
      if (mounted.current) dispatch({ type: "replace", id, info });
    } catch (error) {
      if (mounted.current) setFailure(errorText(error));
    } finally { creating.current = false; }
  }, []);

  const register = React.useCallback((id: string, handle: TerminalViewHandle | null) => {
    if (handle) handles.current.set(id, handle); else handles.current.delete(id);
  }, []);

  const activeHandle = () => tabsState.active ? handles.current.get(tabsState.active) : undefined;

  const onKeyDownCapture = (event: React.KeyboardEvent) => {
    const mod = event.ctrlKey || event.metaKey;
    if (event.defaultPrevented || event.nativeEvent.isComposing || !mod) return;
    // Ctrl+Shift+` is a new terminal; the dock's own Ctrl+` toggle must not see it.
    if (event.shiftKey && event.nativeEvent.code === "Backquote") {
      event.preventDefault(); event.stopPropagation();
      void create();
    } else if (event.key === "Tab" && !event.altKey) {
      event.preventDefault(); event.stopPropagation();
      dispatch({ type: "cycle", delta: event.shiftKey ? -1 : 1 });
    }
  };

  const duplicates = new Map<string, number>();
  const stripTabs: StripTab[] = tabsState.tabs.map(tab => {
    const n = (duplicates.get(tab.title) ?? 0) + 1;
    duplicates.set(tab.title, n);
    const total = tabsState.tabs.filter(other => other.title === tab.title).length;
    // A terminal started in another folder keeps that cwd after a folder switch: say so in the tab.
    const elsewhere = tab.cwd && root && !samePath(tab.cwd, root) ? baseName(tab.cwd) : undefined;
    const base = total > 1 ? `${tab.title} ${n}` : tab.title;
    return {
      id: tab.id,
      label: elsewhere ? `${base} · ${elsewhere}` : base,
      title: (tab.alive ? tab.title : `${tab.title} (exited)`) + (tab.cwd ? `\n${tab.cwd}` : ""),
      icon: <Icon name="terminal" size={12} />,
      dim: !tab.alive,
    };
  });

  const profileItems = (): DkMenuItem[] => [
    { kind: "label", text: "New terminal" },
    ...(profiles.length
      ? profiles.map((profile): DkMenuItem => ({ label: profile.label, icon: "terminal", onSelect: () => { void create(profile.id); } }))
      : [{ label: "Default shell", icon: "terminal", onSelect: () => { void create(); } } as DkMenuItem]),
  ];

  const settingsItems = (): DkMenuItem[] => {
    const active = tabsState.tabs.find(tab => tab.id === tabsState.active);
    const cursor = (style: CursorStyle, label: string): DkMenuItem => ({ kind: "radio", label, checked: settings.cursorStyle === style, onSelect: () => setSettings(s => ({ ...s, cursorStyle: style })) });
    return [
      { label: "Clear", disabled: !active, onSelect: () => activeHandle()?.clear() },
      { label: "Restart", disabled: !active || active.alive, onSelect: () => { if (active) void restart(active.id); } },
      { label: "Kill terminal", icon: "trash", danger: true, disabled: !active, onSelect: () => { if (active) closeTab(active.id); } },
      { kind: "separator" },
      { kind: "submenu", label: "Cursor", hint: settings.cursorStyle[0].toUpperCase() + settings.cursorStyle.slice(1), items: [
        cursor("block", "Block"), cursor("bar", "Bar"), cursor("underline", "Underline"),
        { kind: "separator" },
        { kind: "check", label: "Blinking cursor", checked: settings.cursorBlink, keepOpen: true, onSelect: () => setSettings(s => ({ ...s, cursorBlink: !s.cursorBlink })) },
      ] },
      { kind: "submenu", label: "Scrollback", hint: `${settings.scrollback.toLocaleString("en-US")} lines`, items: SCROLLBACK_CHOICES.map((lines): DkMenuItem => ({ kind: "radio", label: `${lines.toLocaleString("en-US")} lines`, checked: settings.scrollback === lines, onSelect: () => setSettings(s => ({ ...s, scrollback: lines })) })) },
      { kind: "separator" },
      { kind: "check", label: "Copy on select", checked: settings.copyOnSelect, onSelect: () => setSettings(s => ({ ...s, copyOnSelect: !s.copyOnSelect })) },
      ...(profiles.length > 1
        ? [
          { kind: "separator" } as DkMenuItem,
          { kind: "submenu", label: "Default shell", hint: (profiles.find(profile => profile.id === (settings.profile ?? profiles[0].id)) ?? profiles[0]).label, items: profiles.map((profile): DkMenuItem => ({
            kind: "radio", label: profile.label, checked: (settings.profile ?? profiles[0].id) === profile.id,
            onSelect: () => setSettings(s => ({ ...s, profile: profile.id })),
          })) } as DkMenuItem,
        ]
        : []),
    ];
  };

  const lead = api
    ? <TabStrip tabs={stripTabs} active={tabsState.active} label="Terminals" onSelect={id => dispatch({ type: "select", id })} onClose={closeTab}
        onAdd={root ? () => { void create(); } : undefined} addLabel="New terminal (Ctrl+Shift+`)" />
    : undefined;

  const actions = (
    <>
      {elevated && <span className="dk-chip elevated" title="This app runs as administrator, so shells do too.">Administrator</span>}
      {api && root && profiles.length > 1 && (
        <button ref={profilesButton} type="button" className="dk-icon-btn" aria-label="Choose shell" title="Choose shell" aria-haspopup="menu" aria-expanded={menu === "profiles"} onClick={() => setMenu(menu === "profiles" ? null : "profiles")}>
          <Icon name="chevD" size={14} />
        </button>
      )}
      {api && (
        <button ref={settingsButton} type="button" className="dk-icon-btn" aria-label="Terminal settings" title="Terminal settings" aria-haspopup="menu" aria-expanded={menu === "settings"} onClick={() => setMenu(menu === "settings" ? null : "settings")}>
          <Icon name="settings" size={14} />
        </button>
      )}
    </>
  );

  const retry = () => { setFailure(null); void create(); };
  const hasTabs = tabsState.tabs.length > 0;

  let body: React.ReactNode;
  if (!api) body = <div className="dk-empty">The terminal is available in the desktop app.</div>;
  else if (!hasTabs && (booting || busy)) body = (
    <div className="dk-term-state" role="status">
      <span className="status-spinner" aria-hidden="true" />
      <span>Starting terminal…</span>
      <span className="dk-muted">The first start can take a while if the terminal runtime has to be installed.</span>
    </div>
  );
  else if (!hasTabs && failure) body = (
    <div className="dk-term-state" role="alert">
      <Icon name="shieldWarning" size={18} />
      <span>The terminal could not start.</span>
      <span className="dk-muted">{failure}</span>
      <button type="button" className="btn-ghost" onClick={retry}>Try again</button>
    </div>
  );
  else if (!hasTabs && !root) body = <NoFolderNotice purpose="open a terminal" />;
  else if (!hasTabs) body = (
    <div className="dk-term-state">
      <span className="dk-muted">No terminals are running.</span>
      <button type="button" className="btn-ghost" onClick={retry}>New terminal</button>
    </div>
  );
  else body = (
    <>
      {failure && (
        <div className="dk-term-notice" role="alert">
          <span className="dk-term-notice-text">{failure}</span>
          <button type="button" className="btn-ghost" onClick={retry}>Try again</button>
          <button type="button" className="dk-icon-btn" aria-label="Dismiss" title="Dismiss" onClick={() => setFailure(null)}><Icon name="close" size={12} /></button>
        </div>
      )}
      <div className="dk-term-views">
        {tabsState.tabs.map(tab => (
          <TerminalView key={tab.id} tab={tab} active={tab.id === tabsState.active} visible={visible} settings={settings}
            register={register} onRestart={id => { void restart(id); }} onCloseTab={closeTab} />
        ))}
      </div>
    </>
  );

  return (
    <section className="dk-pane" data-pane="terminal" aria-label="Terminal" data-visible={visible || undefined} onKeyDownCapture={onKeyDownCapture}>
      <PaneHeader title="Terminal" icon="terminal" lead={lead} actions={actions} expanded={expanded} onExpand={onExpand} onClose={onClose} />
      <div className="dk-pane-body dk-term-body">{body}</div>
      {menu === "profiles" && <DkMenu anchor={profilesButton} items={profileItems()} align="end" label="New terminal" onClose={() => setMenu(null)} />}
      {menu === "settings" && <DkMenu anchor={settingsButton} items={settingsItems()} align="end" label="Terminal settings" minWidth={210} onClose={() => setMenu(null)} />}
    </section>
  );
}
