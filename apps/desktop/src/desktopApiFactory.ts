/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The renderer's `window.desktop`, built over a transport. The Electron preload passes ipcRenderer; the web bridge passes a
// WebSocket to the same main-process handlers. Keeping one builder means the two can never drift apart.
import type { DesktopApi, Unsubscribe } from "./protocol";
import { WORKSPACE_CHANGED_CHANNEL } from "@opencursor/ui/shared/desktopFolders";

export interface DesktopTransport {
  /** Request/response channel (ipcMain.handle on the other side). */
  call<T>(channel: string, ...args: unknown[]): Promise<T>;
  /** Fire-and-forget channel (ipcMain.on on the other side). */
  post(channel: string, ...args: unknown[]): void;
  /** Main-process pushes on `channel`. */
  subscribe<T>(channel: string, listener: (payload: T) => void): Unsubscribe;
}

/** Bounded listener registration shared by both transports. */
export function limitedSubscribe(add: (channel: string, listener: (payload: unknown) => void) => () => void, max = 64): DesktopTransport["subscribe"] {
  let subscriptions = 0;
  return <T>(channel: string, listener: (payload: T) => void): Unsubscribe => {
    if (typeof listener !== "function") throw new TypeError("An event listener must be a function.");
    if (subscriptions >= max) throw new Error("[LIMIT] Too many desktop event listeners.");
    subscriptions++;
    const remove = add(channel, listener as (payload: unknown) => void);
    let active = true;
    return () => { if (!active) return; active = false; subscriptions--; remove(); };
  };
}

export function createDesktopApi({ call, post, subscribe }: DesktopTransport): DesktopApi {
  return {
    state: () => call("desktop:state"),
    selectWorkspace: path => call("desktop:workspace", path),
    closeWorkspace: () => call("desktop:workspace:close"),
    onWorkspaceChanged: listener => subscribe(WORKSPACE_CHANGED_CHANNEL, listener),
    settings: {
      open: section => call("desktop:settings:open", section),
      close: () => post("desktop:settings:close"),
      post: message => post("desktop:settings:post", message),
      onMessage: listener => subscribe("desktop:settings:message", listener),
      onEvent: listener => subscribe("desktop:settings:event", listener),
    },
    prompt: {
      ready: () => post("desktop:prompt:ready"),
      onQuestion: listener => subscribe("desktop:prompt", listener),
      onCancel: listener => subscribe("desktop:prompt:cancel", listener),
      answer: (id, value) => post("desktop:prompt:result", id, value),
    },
    computer: {
      state: () => call("desktop:computer:state"),
      stop: () => call("desktop:computer:stop"),
      onState: listener => subscribe("desktop:computer:state", listener),
      displays: () => call("desktop:computer:displays"),
      onDisplays: listener => subscribe("desktop:computer:displays", listener),
    },
    folders: {
      recent: () => call("desktop:folders:recent"),
      forget: path => call("desktop:folders:forget", path),
      browse: path => call("desktop:folders:browse", path),
      open: path => call("desktop:folders:open", path),
      onPickRequest: listener => subscribe("desktop:folders:pick", listener),
      answerPick: (id, path) => post("desktop:folders:picked", id, path),
    },
    fs: {
      list: opts => call("desktop:fs:list", opts),
      read: opts => call("desktop:fs:read", opts),
      stat: opts => call("desktop:fs:stat", opts),
      find: opts => call("desktop:fs:find", opts),
    },
    git: {
      status: opts => call("desktop:git:status", opts),
      diff: opts => call("desktop:git:diff", opts),
      log: opts => call("desktop:git:log", opts),
    },
    terminal: {
      profiles: () => call("desktop:terminal:profiles"),
      list: () => call("desktop:terminal:list"),
      create: opts => call("desktop:terminal:create", opts),
      attach: opts => call("desktop:terminal:attach", opts),
      write: (id, data) => post("desktop:terminal:write", id, data),
      resize: (id, cols, rows) => post("desktop:terminal:resize", id, cols, rows),
      ack: (id, chars) => post("desktop:terminal:ack", id, chars),
      kill: id => call("desktop:terminal:kill", id),
      onData: listener => subscribe("desktop:terminal:data", listener),
      onExit: listener => subscribe("desktop:terminal:exit", listener),
    },
    ssh: {
      hosts: options => call("desktop:ssh:hosts", options),
      connect: hostId => call("desktop:ssh:connect", { hostId }),
      disconnect: hostId => call("desktop:ssh:disconnect", { hostId }),
      status: () => call("desktop:ssh:status"),
      onStatus: listener => subscribe("desktop:ssh:status", listener),
      home: hostId => call("desktop:ssh:home", { hostId }),
      list: options => call("desktop:ssh:list", options),
      mkdir: options => call("desktop:ssh:mkdir", options),
      relink: (fromHostId, toHostId) => call("desktop:ssh:relink", { fromHostId, toHostId }),
      unlink: fromHostId => call("desktop:ssh:unlink", { fromHostId }),
    },
    browser: {
      create: opts => call("desktop:browser:create", opts),
      navigate: (viewId, url) => call("desktop:browser:navigate", viewId, url),
      back: viewId => post("desktop:browser:back", viewId),
      forward: viewId => post("desktop:browser:forward", viewId),
      reload: (viewId, ignoreCache) => post("desktop:browser:reload", viewId, ignoreCache),
      stop: viewId => post("desktop:browser:stop", viewId),
      setBounds: (viewId, rect) => post("desktop:browser:bounds", viewId, rect),
      setVisible: (viewId, visible) => post("desktop:browser:visible", viewId, visible),
      focus: viewId => post("desktop:browser:focus", viewId),
      snapshot: viewId => call("desktop:browser:snapshot", viewId),
      saveScreenshot: viewId => call("desktop:browser:screenshot", viewId),
      pickElement: (viewId, enabled) => call("desktop:browser:pick", viewId, enabled),
      detectServers: () => call("desktop:browser:servers"),
      openDevTools: viewId => call("desktop:browser:devtools", viewId),
      list: () => call("desktop:browser:list"),
      captureFrame: viewId => call("desktop:browser:captureFrame", viewId),
      getElement: id => call("desktop:browser:getElement", id),
      setUserAgent: (viewId, userAgent) => call("desktop:browser:setUserAgent", viewId, userAgent),
      saveImage: (dataUrl, suggestedName) => call("desktop:browser:saveImage", dataUrl, suggestedName),
      takeOver: viewId => call("desktop:browser:takeOver", viewId),
      prefs: () => call("desktop:browser:prefs"),
      destroy: viewId => call("desktop:browser:destroy", viewId),
      clearData: () => call("desktop:browser:clearData"),
      onEvent: listener => subscribe("desktop:browser:event", listener),
    },
    system: {
      reveal: opts => call("desktop:system:reveal", opts),
      fileAction: opts => call("desktop:system:fileAction", opts),
      openExternal: url => call("desktop:system:openExternal", url),
      copyText: text => call("desktop:system:copyText", text),
      edit: action => call("desktop:system:edit", action),
      setZoom: action => call("desktop:system:zoom", action),
      toggleFullScreen: () => call("desktop:system:fullscreen"),
      windowAction: action => call("desktop:system:window", action),
      setAppearance: value => call("desktop:system:appearance", value),
      setHardwareAcceleration: enabled => call("desktop:system:hardwareAcceleration", enabled),
      setUpdateChecks: enabled => call("desktop:system:updateChecks", enabled),
    },
    update: { check: () => call("desktop:update:check") },
    remote: {
      state: () => call("desktop:remote:state"),
      set: on => call("desktop:remote:set", on),
      copyLink: () => call("desktop:remote:copyLink"),
    },
    prefs: {
      all: () => call("desktop:prefs:all"),
      set: (name, value) => call("desktop:prefs:set", name, value),
    },
    view: {
      onActive: listener => subscribe("desktop:view:active", listener),
      state: () => call("desktop:view:state"),
      takeOver: () => call("desktop:view:takeover"),
    },
  };
}
