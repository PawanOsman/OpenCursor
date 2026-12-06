/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Session-level handlers of the browser partitions. Electron allows ONE listener per webRequest event per session, so every feature
// (file:/chrome: block, header rules, image blocking, cookie policy) goes through a single dispatcher per event that reads live settings.
import * as fs from "node:fs";
import * as path from "node:path";
import type { DownloadItem, Session, WebContents } from "electron";
import type { HostAnswer, HostQuestion } from "@opencursor/ui/shared/hostPrompt";
import type { BrowserEvent } from "@opencursor/ui/shared/desktopApi";
import { applyRules, compileRules, type CompiledRule, type HeaderMap } from "./headerRules";
import { cookieDecision, stripHeader } from "./cookiesPolicy";
import { combineModes, permissionName, resolveSite } from "./sitePolicy";
import { acceptLanguage, effectiveUserAgent } from "./userAgent";
import { toProxyConfig } from "./proxy";
import { uniqueDownloadPath } from "./downloadPath";
import type { BrowserSettingsStore } from "./settingsStore";
import type { BrowserSettings } from "./settings";

export interface DownloadRecord { id: number; viewId: string; file: string; url: string; size: number; state: "pending" | "started" | "completed" | "cancelled" | "failed"; item?: DownloadItem }

export interface DispatchContext {
  store: BrowserSettingsStore;
  emit(event: BrowserEvent): void;
  viewIdOf(wc: WebContents | null | undefined): string | undefined;
  canPrompt(): boolean;
  prompt(question: HostQuestion): Promise<HostAnswer>;
  downloadsDir(): string;
  downloads: DownloadRecord[];
  /** Hosts the user chose to proceed to despite a certificate error (this run only). */
  tempAllowedHosts: Set<string>;
  baseUserAgent(ses: Session): string;
}

const cap = (v: string, n: number) => v.slice(0, n);
/** Targets promised to downloads that have not created their file yet (two downloads of one name must not pick the same path). */
const reservedDownloadPaths = new Set<string>();
/** Download record ids never repeat, even after the list of records is trimmed. */
let downloadSeq = 0;

let compiledFor: { headers: BrowserSettings["headers"]; request: CompiledRule[]; response: CompiledRule[] } | undefined;
function compiled(settings: BrowserSettings) {
  if (!compiledFor || compiledFor.headers !== settings.headers) compiledFor = { headers: settings.headers, request: compileRules(settings.headers, "request"), response: compileRules(settings.headers, "response") };
  return compiledFor;
}

const firstPartyOf = (wc: WebContents | null | undefined): string | undefined => { try { return wc && !wc.isDestroyed() ? wc.getURL() : undefined; } catch { return undefined; } };

/** Installs everything that does not depend on settings values (the handlers read them live). Call once per session. */
export function installSessionDispatchers(ses: Session, ctx: DispatchContext): void {
  const settings = () => ctx.store.get();

  // ---- permissions: default deny, per-site allow / ask
  const decidePermission = async (wc: WebContents | null, electronName: string, details: { mediaTypes?: readonly string[]; requestingUrl?: string }, ask: boolean): Promise<boolean> => {
    const names = permissionName(electronName, details);
    const url = details.requestingUrl || firstPartyOf(wc) || "";
    if (!names || !url) return false;
    const site = resolveSite(settings().site, url);
    const mode = combineModes(names.map(n => site.permissions[n]));
    if (mode === "allow") return true;
    if (mode === "block" || !ask || !ctx.canPrompt()) return false;
    const answer = await ctx.prompt({ kind: "confirm", level: "info", message: `${new URL(url).host} wants to use: ${names.join(", ")}`, detail: "Change defaults in Settings > Browser > Site permissions.", buttons: ["Allow", "Block"] });
    return answer === "Allow";
  };
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    void decidePermission(wc, permission, details as { mediaTypes?: readonly string[]; requestingUrl?: string }, true).then(ok => {
      if (!ok) ctx.emit({ type: "blocked", viewId: ctx.viewIdOf(wc) ?? "", url: cap((details as { requestingUrl?: string }).requestingUrl ?? "", 8192), reason: "permission" });
      callback(ok);
    }, () => callback(false));
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    const names = permissionName(permission, details as { mediaTypes?: readonly string[] });
    if (!names) return false;
    const url = requestingOrigin || firstPartyOf(wc) || "";
    if (!url) return false;
    return combineModes(names.map(n => resolveSite(settings().site, url).permissions[n])) === "allow";
  });
  ses.setDevicePermissionHandler(() => false);

  // ---- web requests (one dispatcher per event)
  ses.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    if (url.startsWith("file:") || url.startsWith("chrome:")) return callback({ cancel: true });
    if (details.resourceType === "image") {
      const first = firstPartyOf(details.webContents) ?? url;
      if (!resolveSite(settings().site, first).images) return callback({ cancel: true });
    }
    callback({});
  });
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const s = settings();
    let headers = details.requestHeaders as HeaderMap;
    let changed = false;
    const first = firstPartyOf(details.webContents);
    if (first && cookieDecision(s.cookies, details.url, first) === "block" && Object.keys(headers).some(k => k.toLowerCase() === "cookie")) { headers = stripHeader(headers as Record<string, string>, "cookie"); changed = true; }
    if (s.locale.dnt && !Object.keys(headers).some(k => k.toLowerCase() === "dnt")) { headers = { ...headers, DNT: "1" }; changed = true; }
    if (s.locale.gpc && !Object.keys(headers).some(k => k.toLowerCase() === "sec-gpc")) { headers = { ...headers, "Sec-GPC": "1" }; changed = true; }
    const rules = compiled(s).request;
    if (rules.length) {
      const r = applyRules(headers, rules, { url: details.url, method: details.method, resourceType: details.resourceType ?? "other" }, "request");
      if (r.changed) { headers = r.headers; changed = true; }
    }
    callback(changed ? { requestHeaders: headers as Record<string, string> } : {});
  });
  ses.webRequest.onHeadersReceived((details, callback) => {
    const s = settings();
    let headers = (details.responseHeaders ?? {}) as HeaderMap;
    let changed = false;
    const first = firstPartyOf(details.webContents);
    if (first && cookieDecision(s.cookies, details.url, first) === "block" && Object.keys(headers).some(k => k.toLowerCase() === "set-cookie")) { headers = stripHeader(headers as Record<string, string[]>, "set-cookie"); changed = true; }
    const rules = compiled(s).response;
    if (rules.length) {
      const r = applyRules(headers, rules, { url: details.url, method: details.method, resourceType: details.resourceType ?? "other" }, "response");
      if (r.changed) { headers = r.headers; changed = true; }
    }
    callback(changed ? { responseHeaders: headers as Record<string, string[]> } : {});
  });

  // ---- downloads
  ses.on("will-download", (event, item, contents) => {
    const s = settings().downloads;
    const viewId = ctx.viewIdOf(contents) ?? "";
    const record: DownloadRecord = { id: ++downloadSeq, viewId, file: item.getFilename(), url: cap(item.getURL(), 2048), size: item.getTotalBytes(), state: "pending", item };
    if (s.mode === "block") {
      event.preventDefault();
      ctx.emit({ type: "blocked", viewId, url: record.url, reason: "download" });
      return;
    }
    ctx.downloads.push(record);
    if (ctx.downloads.length > 100) ctx.downloads.shift();
    // The save path must be chosen inside this event (Electron fixes the target when the handler returns), so it is chosen now, before the
    // user is asked; a held download is paused, so nothing but an empty placeholder can exist until they agree.
    const dir = s.folder || ctx.downloadsDir();
    const target = uniqueDownloadPath(dir, item.getFilename(), candidate => fs.existsSync(candidate) || reservedDownloadPaths.has(candidate));
    reservedDownloadPaths.add(target);
    item.setSavePath(target);
    // A tiny file can finish even while the item is paused, so the handlers go on before anyone is asked.
    let answered = s.mode === "auto";
    let outcome: string | undefined;
    const finish = (state: string) => {
      reservedDownloadPaths.delete(target);
      record.state = state === "completed" ? "completed" : state === "cancelled" ? "cancelled" : "failed";
      record.item = undefined;
      ctx.emit({ type: "download", viewId, file: record.file, size: record.size, state: record.state as "completed" | "cancelled" | "failed" });
    };
    item.on("updated", () => { record.size = item.getTotalBytes(); });
    item.once("done", (_e, state) => { outcome = state; if (answered) finish(state); });
    const start = () => {
      answered = true;
      record.state = "started";
      ctx.emit({ type: "download", viewId, file: record.file, size: record.size, state: "started" });
      if (outcome) finish(outcome);
    };
    const drop = () => {
      record.state = "cancelled"; record.item = undefined;
      try { item.cancel(); } catch { /* already finished */ }
      reservedDownloadPaths.delete(target);
      for (const leftover of [target, `${target}.crdownload`]) { try { fs.rmSync(leftover, { force: true }); } catch { /* not created */ } }
    };
    if (s.mode === "auto") return start();
    if (!ctx.canPrompt()) { event.preventDefault(); reservedDownloadPaths.delete(target); record.state = "cancelled"; return; }
    // ask: hold the item until the user answers in the main window (no native box).
    item.pause();
    void ctx.prompt({ kind: "confirm", level: "info", message: `Download ${record.file}?`, detail: `${record.size > 0 ? Math.round(record.size / 1024) + " KB from " : "From "}${(() => { try { return new URL(record.url).host; } catch { return record.url; } })()}`, buttons: ["Download", "Cancel"] }).then(answer => {
      if (answer === "Download") { start(); item.resume(); } else drop();
    }, drop);
  });
}

/** Applies the parts of the settings that Electron holds as session state. Call on every settings change and once per new session. */
export async function applyLiveSettings(ses: Session, ctx: DispatchContext): Promise<void> {
  const s = ctx.store.get();
  ses.setUserAgent(effectiveUserAgent(s.userAgent, ctx.baseUserAgent(ses)), acceptLanguage(s));
  try {
    const cfg = toProxyConfig(s.proxy);
    await ses.setProxy(cfg);
  } catch (error) { console.warn("could not apply the browser proxy", error); }
}

export function webrtcPolicy(mode: BrowserSettings["network"]["webrtc"]): "default" | "default_public_interface_only" | "disable_non_proxied_udp" {
  return mode === "publicOnly" ? "default_public_interface_only" : mode === "proxied" || mode === "disabled" ? "disable_non_proxied_udp" : "default";
}
