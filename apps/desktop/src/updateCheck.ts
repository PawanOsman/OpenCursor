/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Update check. The app downloads one small JSON file (metadata.json at the repository root, whose `desktop` section is
// written by apps/desktop/scripts/write-update-metadata.cjs at release time; other top-level sections are free for other metadata), compares its version with the running one and, when it is newer,
// tells the window to show a banner with a download button. Nothing is downloaded or installed here: the button opens the
// installer's release URL in the browser. Only the file is requested; no identifier, version or path is sent.
import type { DesktopUpdateInfo } from "@opencursor/ui/shared/desktopApi";

export const UPDATE_METADATA_URL = "https://raw.githubusercontent.com/PawanOsman/OpenCursor/main/metadata.json";
/** Links in the metadata are only ever offered when they point into this repository's releases. */
const RELEASES_PREFIX = "https://github.com/PawanOsman/OpenCursor/releases/";
const MAX_METADATA_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const FRESH_MS = 60 * 60 * 1000;
const FAILED_RETRY_MS = 10 * 60 * 1000;

export interface UpdateDownload { file: string; url: string; sha256?: string; size?: number }
export interface UpdateMetadata {
  version: string;
  releasedAt?: string;
  notesUrl?: string;
  /** Keyed `<platform>-<arch>`, for example `win32-x64` or `linux-arm64`. `portable` is the single-file build, when there is one. */
  downloads: Record<string, { installer: UpdateDownload; portable?: UpdateDownload }>;
}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Negative when `a` is older than `b`. A pre-release sorts before the same release; build metadata is not allowed. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => { const [core, pre] = v.split("-", 2); return { nums: core.split(".").map(Number), pre }; };
  const x = split(a), y = split(b);
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1;
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1;
  if (y.pre === undefined) return -1;
  return x.pre < y.pre ? -1 : 1;
}

const RELEASES = new URL(RELEASES_PREFIX);

/**
 * The link as the browser will open it, or undefined unless it points into this repository's releases. The text is parsed first and
 * the parsed address is what gets checked: a prefix test on the raw text would let `releases/../../../other/repo` through, because
 * the browser resolves the `..` segments afterwards.
 */
export function releaseUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 600) return undefined;
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  if (url.origin !== RELEASES.origin || url.username || url.password) return undefined;
  // `pathname` is already normalised (`..`, `.` and their %2e spellings are resolved). An encoded separator is never part of a release link.
  if (!url.pathname.startsWith(RELEASES.pathname) || /%2f|%5c|\\/i.test(url.pathname)) return undefined;
  return url.href;
}

function parseDownload(value: unknown): UpdateDownload | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const url = releaseUrl(raw.url);
  if (!url || typeof raw.file !== "string" || !raw.file || raw.file.length > 200) return undefined;
  return {
    file: raw.file, url,
    sha256: typeof raw.sha256 === "string" && /^[0-9a-f]{64}$/i.test(raw.sha256) ? raw.sha256.toLowerCase() : undefined,
    size: typeof raw.size === "number" && Number.isFinite(raw.size) && raw.size > 0 ? raw.size : undefined,
  };
}

/** Reads the `desktop` section of metadata.json. Returns undefined for anything that is not well formed, so a bad file never produces a banner. */
export function parseUpdateMetadata(text: string): UpdateMetadata | undefined {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return undefined; }
  const section = raw && typeof raw === "object" ? (raw as Record<string, unknown>).desktop : undefined;
  if (!section || typeof section !== "object") return undefined;
  const record = section as Record<string, unknown>;
  if (typeof record.version !== "string" || !VERSION.test(record.version)) return undefined;
  const downloads: UpdateMetadata["downloads"] = {};
  if (record.downloads && typeof record.downloads === "object") {
    for (const [platform, entry] of Object.entries(record.downloads as Record<string, unknown>)) {
      if (!/^[a-z0-9]+-[a-z0-9]+$/.test(platform) || !entry || typeof entry !== "object") continue;
      const installer = parseDownload((entry as Record<string, unknown>).installer);
      if (!installer) continue;
      downloads[platform] = { installer, portable: parseDownload((entry as Record<string, unknown>).portable) };
    }
  }
  return {
    version: record.version,
    releasedAt: typeof record.releasedAt === "string" && record.releasedAt.length <= 40 ? record.releasedAt : undefined,
    notesUrl: releaseUrl(record.notesUrl),
    downloads,
  };
}

export interface UpdateContext { current: string; platform: string; arch: string; portable: boolean }

/** The banner's content, or undefined when the metadata is not newer or offers nothing for this machine. */
export function updateFor(meta: UpdateMetadata, ctx: UpdateContext): DesktopUpdateInfo | undefined {
  if (!VERSION.test(ctx.current) || compareVersions(ctx.current, meta.version) >= 0) return undefined;
  const entry = meta.downloads[`${ctx.platform}-${ctx.arch}`];
  const pick = entry ? (ctx.portable && entry.portable ? entry.portable : entry.installer) : undefined;
  // A platform without a build (macOS today) still hears about the release, through its notes page.
  const url = pick?.url ?? meta.notesUrl;
  if (!url) return undefined;
  return { version: meta.version, current: ctx.current, url, fileName: pick?.file, notesUrl: meta.notesUrl, releasedAt: meta.releasedAt };
}

export type FetchText = (url: string, signal: AbortSignal) => Promise<string>;

/** Default transport: Electron's net stack is not needed for one public file. */
export const fetchText: FetchText = async (url, signal) => {
  const response = await fetch(url, { signal, redirect: "follow", credentials: "omit", cache: "no-store", headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_METADATA_BYTES) throw new Error("Update metadata is too large");
  const text = await response.text();
  if (text.length > MAX_METADATA_BYTES) throw new Error("Update metadata is too large");
  return text;
};

export interface UpdateCheckerOptions {
  url: string;
  context: () => UpdateContext;
  enabled: () => boolean;
  fetchText?: FetchText;
  now?: () => number;
}

/** Caches the answer for an hour (ten minutes after a failure) so every window and timer shares one request. */
export class UpdateChecker {
  private cached: { at: number; ttl: number; info: DesktopUpdateInfo | undefined } | undefined;
  private inflight: Promise<DesktopUpdateInfo | undefined> | undefined;
  constructor(private readonly options: UpdateCheckerOptions) {}

  check(): Promise<DesktopUpdateInfo | undefined> {
    if (!this.options.enabled()) return Promise.resolve(undefined);
    const now = (this.options.now ?? Date.now)();
    if (this.cached && now - this.cached.at < this.cached.ttl) return Promise.resolve(this.cached.info);
    this.inflight ??= this.load(now).finally(() => { this.inflight = undefined; });
    return this.inflight;
  }

  private async load(now: number): Promise<DesktopUpdateInfo | undefined> {
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    try {
      const text = await (this.options.fetchText ?? fetchText)(this.options.url, signal);
      const meta = parseUpdateMetadata(text);
      const info = meta ? updateFor(meta, this.options.context()) : undefined;
      this.cached = { at: now, ttl: meta ? FRESH_MS : FAILED_RETRY_MS, info };
      return info;
    } catch {
      this.cached = { at: now, ttl: FAILED_RETRY_MS, info: undefined };
      return undefined;
    }
  }
}
