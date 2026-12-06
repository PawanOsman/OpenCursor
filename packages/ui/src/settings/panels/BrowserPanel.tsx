/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Settings > Browser (OpenCursor Desktop only). One page per area, all backed by the browser host through browserRpc:
// the host persists <data dir>/browser/settings.json and applies every change live to the browser pane.
import * as React from "react";
import type { BrowserSettings } from "@opencursor/core/agent/browser/settings";
import { PAGES, isPageId, type PageId } from "./browser/model";
import { browserRpc } from "./browser/rpc";
import { Notice } from "./browser/ui";
import { AgentPage, AdvancedPage, DownloadsPage, GeneralPage, UserAgentPage } from "./browser/BasicPages";
import { CookiesPage } from "./browser/CookiesPage";
import { HeadersPage } from "./browser/HeadersPage";
import { NetworkPage } from "./browser/NetworkPage";
import { PrivacyPage, SitesPage } from "./browser/PrivacyPages";
import { SettingsTabs } from "./SettingsTabs";
import "./browser/browser-panel.css";

export interface BrowserInfo {
  settings: BrowserSettings;
  secretsPersistent: boolean;
  uaPresets: { id: string; label: string; ua: string }[];
  devices: string[];
  effectiveUserAgent: string;
  partitions: { id: string; label: string }[];
  downloadsDir: string;
}
export interface PageProps {
  info: BrowserInfo;
  settings: BrowserSettings;
  /** Merges whole sections (`{ agent: { enabled: false } }`); `proxyPassword` is stored separately and never echoed back. */
  update(patch: Record<string, unknown>, secrets?: { proxyPassword?: string }): Promise<void>;
  reload(): Promise<void>;
}

export function useBrowserSettings() {
  const [info, setInfo] = React.useState<BrowserInfo>();
  const [error, setError] = React.useState<string>();
  const reload = React.useCallback(async () => {
    try { setInfo(await browserRpc<BrowserInfo>("get")); setError(undefined); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  React.useEffect(() => { void reload(); }, [reload]);
  const update = React.useCallback(async (patch: Record<string, unknown>, secrets?: { proxyPassword?: string }) => {
    // Optimistic: show the new value at once, then take what the host validated.
    setInfo(previous => {
      if (!previous) return previous;
      const next = { ...previous.settings } as unknown as Record<string, unknown>;
      for (const [k, v] of Object.entries(patch)) next[k] = v && typeof v === "object" && !Array.isArray(v) ? { ...(next[k] as object), ...v } : v;
      return { ...previous, settings: next as unknown as BrowserSettings };
    });
    try {
      const reply = await browserRpc<{ settings: BrowserSettings }>("update", { patch, ...(secrets?.proxyPassword !== undefined ? { proxyPassword: secrets.proxyPassword } : {}) });
      setInfo(previous => previous ? { ...previous, settings: reply.settings } : previous);
      setError(undefined);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); await reload(); }
  }, [reload]);
  return { info, error, update, reload };
}

export function BrowserPanel() {
  const { info, error, update, reload } = useBrowserSettings();
  const [page, setPage] = React.useState<PageId>(() => { try { const v = sessionStorage.getItem("browserPage"); return isPageId(v) ? v : "general"; } catch { return "general"; } });
  const choose = (id: PageId) => { setPage(id); try { sessionStorage.setItem("browserPage", id); } catch { /* storage may be blocked */ } };
  return (
    <>
      <h1 className="page-title">Browser</h1>
      <p className="page-sub">Settings for the browser pane and for the browser the agent controls. Changes apply immediately.</p>
      <SettingsTabs label="Browser settings" value={page} onChange={choose} tabs={PAGES} idPrefix="browser-tab" panelId="browser-page" />
      {error && <Notice tone="error">{error}</Notice>}
      <div id="browser-page" role="tabpanel" aria-labelledby={`browser-tab-${page}`}>
        {!info ? (error ? null : <p className="row-desc">Loading…</p>) : (
          <>
            {page === "general" && <GeneralPage info={info} settings={info.settings} update={update} reload={reload} />}
            {page === "useragent" && <UserAgentPage info={info} settings={info.settings} update={update} reload={reload} />}
            {page === "network" && <NetworkPage info={info} settings={info.settings} update={update} reload={reload} />}
            {page === "headers" && <HeadersPage info={info} settings={info.settings} update={update} reload={reload} />}
            {page === "cookies" && <CookiesPage info={info} settings={info.settings} update={update} reload={reload} />}
            {page === "sites" && <SitesPage info={info} settings={info.settings} update={update} reload={reload} />}
            {page === "privacy" && <PrivacyPage info={info} settings={info.settings} update={update} reload={reload} />}
            {page === "downloads" && <DownloadsPage info={info} settings={info.settings} update={update} reload={reload} />}
            {page === "agent" && <AgentPage info={info} settings={info.settings} update={update} reload={reload} />}
            {page === "advanced" && <AdvancedPage info={info} settings={info.settings} update={update} reload={reload} />}
          </>
        )}
      </div>
    </>
  );
}
