/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The per-tab automation engine: snapshot/refs, actionability, input, waits, evaluate, emulation, screenshots.
// Talks only to the Cdp and PageApi interfaces, so it is unit-testable with a fake transport.
import { buildSnapshot, diffSnapshot, type AxNode, type RefInfo } from "./snapshot";
import { chordEvents, modifierMask, parseChord } from "./keys";
import { TabCapture, formatConsole, formatNetwork, type Cdp } from "./cdp";
import { deviceByName, DEVICE_NAMES, NETWORK_PRESETS } from "./devices";
import * as S from "./pageScripts";

export class BrowserToolError extends Error {}
export interface NavWatch { started: boolean; commit: boolean; dom: boolean; load: boolean; fail?: { errorCode?: number; errorDescription?: string; url?: string }; stop(): void }
export type Args = Record<string, any>;
export interface ActionResult { text: string; image?: { mime: string; base64: string }; /** Set by navigation-like actions so the caller can skip the diff. */ navigated?: boolean }

export interface PageApi {
  url(): string; title(): string; isLoading(): boolean; canGoBack(): boolean; canGoForward(): boolean;
  load(url: string): void; back(): void; forward(): void; reload(hard: boolean): void;
  onEvent(event: "start-nav" | "commit" | "dom-ready" | "load" | "stop" | "fail", fn: (info?: any) => void): () => void;
}
export interface EngineDeps {
  settings(): { snapshotMaxChars: number; actionTimeoutMs: number };
  /** Resizes/encodes a screenshot for the model. */
  processImage?(png: Buffer, opts: { format: "png" | "jpeg"; quality: number; maxEdge: number }): Promise<{ base64: string; mime: string }>;
  /**
   * Decides whether upload_file may read a path the model gave, and where it really leads. `workspaceRoot` is the folder core stamped on
   * the call (never the model's). Without this hook nothing can be uploaded.
   */
  resolveUpload?(path: string, workspaceRoot: string | undefined): Promise<{ path: string } | { problem: string }>;
  /** Electron has no Page.printToPDF over the debugger: the host prints through webContents instead. */
  printToPdf?(args: Args): Promise<Buffer>;
}

export const LIMITS = { text: 24_000, html: 24_000, evaluate: 50_000, networkRows: 100, body: 50_000, consoleRows: 200, maxTimeout: 120_000, maxTypeDelay: 200, maxWait: 30_000, screenshotEdge: 1568 } as const;

export const sleep = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new BrowserToolError("stopped"));
  const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(timer); reject(new BrowserToolError("stopped by the user")); };
  signal?.addEventListener("abort", onAbort, { once: true });
});

const clampMs = (v: unknown, fallback: number): number => typeof v === "number" && Number.isFinite(v) ? Math.min(LIMITS.maxTimeout, Math.max(100, Math.round(v))) : fallback;
const arg = <T,>(v: T | undefined, name: string, hint: string): T => { if (v === undefined || v === null || v === "") throw new BrowserToolError(`${name} is required ${hint}`); return v; };

interface Located { objectId: string; sessionId?: string; backendNodeId?: number; label: string; /** Frame the element lives in (set for elements found by a snapshot). */ frameId?: string }
export interface PendingDialog { type: string; message: string; defaultPrompt?: string }

export function globToRegExp(glob: string): RegExp {
  if (glob.startsWith("/") && glob.lastIndexOf("/") > 0) { try { return new RegExp(glob.slice(1, glob.lastIndexOf("/")), glob.slice(glob.lastIndexOf("/") + 1) || "i"); } catch { /* fall through to glob */ } }
  return new RegExp("^" + glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*").replace(/\?/g, ".") + "$", "i");
}

export class TabEngine {
  private refs = new Map<string, RefInfo & { gen: number }>();
  private refByNode = new Map<number, string>();
  private nextRef = 1; private nextFrame = 1;
  private generation = 0;
  private lastLines: string[] | undefined;
  private lastUrl = "";
  private frameRefs = new Map<string, number>();
  /** Out-of-process iframes: target (= frame) id -> flattened CDP session. */
  private frameSessions = new Map<string, string>();
  /** For every iframe seen in a snapshot: the iframe element (in its parent) and the frame that contains it (undefined = the top document). */
  private frameOwners = new Map<string, { owner: number; parent?: string }>();
  private pendingDialog: PendingDialog | undefined;
  private pendingChooser: { backendNodeId?: number; mode: string } | undefined;
  private dialogWaiters = new Set<() => void>();
  private emulation: Record<string, unknown> = {};
  private dragIntercepted: unknown;
  private offs: (() => void)[] = [];
  private enabled = false;

  constructor(readonly tabId: string, private readonly cdp: Cdp, private readonly page: PageApi, readonly capture: TabCapture, private readonly deps: EngineDeps) {
    this.capture.attach(cdp);
    this.offs.push(
      cdp.on("Page.javascriptDialogOpening", p => { this.pendingDialog = { type: p.type, message: String(p.message ?? "").slice(0, 500), defaultPrompt: p.defaultPrompt }; for (const w of [...this.dialogWaiters]) w(); }),
      cdp.on("Page.javascriptDialogClosed", () => { this.pendingDialog = undefined; }),
      cdp.on("Page.fileChooserOpened", p => { this.pendingChooser = { backendNodeId: p.backendNodeId, mode: p.mode ?? "selectSingle" }; }),
      cdp.on("Input.dragIntercepted", p => { this.dragIntercepted = p.data; }),
      cdp.on("Target.attachedToTarget", (p) => {
        const info = p.targetInfo;
        if (info?.type !== "iframe" || !p.sessionId) return;
        const sessionId: string = p.sessionId;
        // A cross-process frame is its own CDP target: the DOM and runtime agents must be on before refs inside it resolve, so the session is
        // published to the lookups (which wait for it) only once those were answered. The accessibility agent is switched on without waiting
        // (waiting for it first made the frame's tree come back repeated). Auto-attach is turned on in the frame too, so a cross-process
        // frame nested inside it gets its own session.
        void this.cdp.send("Accessibility.enable", undefined, sessionId).catch(() => undefined);
        void (async () => {
          for (const method of ["DOM.enable", "Runtime.enable"]) await this.cdp.send(method, undefined, sessionId).catch(() => undefined);
          await this.cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => undefined);
          this.frameSessions.set(info.targetId, sessionId);
        })();
      }),
      cdp.on("Target.detachedFromTarget", p => { for (const [k, v] of this.frameSessions) if (v === p.sessionId) this.frameSessions.delete(k); }),
    );
  }

  dispose(): void { this.capture.detach(); for (const off of this.offs) off(); this.offs = []; }

  /** Dialog opened by the page that nobody answered yet (for tool results). */
  get dialog(): PendingDialog | undefined { return this.pendingDialog; }
  /** Called by the host when the tab navigated: refs of the old document are meaningless. */
  onNavigated(): void { this.refs.clear(); this.refByNode.clear(); this.lastLines = undefined; this.frameRefs.clear(); this.frameOwners.clear(); }

  private async ensure(): Promise<void> {
    if (this.enabled) return;
    await (this.cdp as { enable?: () => Promise<void> }).enable?.();
    await this.cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }).catch(() => undefined);
    this.enabled = true;
  }

  // ------------------------------------------------------------ refs and element resolution

  private refFor(backendNodeId: number, kind: "element" | "frame" = "element"): string {
    const existing = this.refByNode.get(backendNodeId);
    if (existing) return existing;
    const ref = kind === "frame" ? `f${this.nextFrame++}` : `e${this.nextRef++}`;
    this.refByNode.set(backendNodeId, ref);
    return ref;
  }

  private async resolveRef(ref: string): Promise<Located> {
    const info = this.refs.get(ref);
    if (!info) {
      const frame = this.frameRefs.get(ref);
      if (frame !== undefined) return this.resolveNode(frame, ref);
      throw new BrowserToolError(`ref ${ref} is not known in this tab. Call snapshot to get current refs (they look like e12).`);
    }
    try { return await this.resolveNode(info.backendNodeId, ref, info); }
    catch {
      throw new BrowserToolError(`ref ${ref} is stale (the page changed since the snapshot${info.gen < this.generation ? "" : ""}). Take a new snapshot and use the new ref.`);
    }
  }

  private async resolveNode(backendNodeId: number, label: string, info?: RefInfo): Promise<Located> {
    const sessionId = info?.frameId ? this.frameSessions.get(info.frameId) : undefined;
    const r = await this.cdp.send("DOM.resolveNode", { backendNodeId }, sessionId);
    const objectId = r?.object?.objectId;
    if (!objectId) throw new Error("no object");
    return { objectId, sessionId, backendNodeId, frameId: info?.frameId, label: info ? `${info.role} ${JSON.stringify(info.name)} (${label})` : label };
  }

  /** Locator strings: CSS, text=, role=, xpath=. Ambiguity is an error that lists candidates with refs. */
  private async locateAll(selector: string): Promise<Located[]> {
    const expression = `(${S.LOCATE_FN})(${JSON.stringify(selector)})`;
    const r = await this.cdp.send("Runtime.evaluate", { expression, returnByValue: false, awaitPromise: false });
    if (r.exceptionDetails) throw new BrowserToolError(`selector ${JSON.stringify(selector)} is invalid: ${String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).split("\n")[0]}`);
    const arrayId = r.result?.objectId;
    if (!arrayId) return [];
    const props = await this.cdp.send("Runtime.getProperties", { objectId: arrayId, ownProperties: true });
    const out: Located[] = [];
    for (const p of props.result ?? []) {
      if (!/^\d+$/.test(p.name) || !p.value?.objectId) continue;
      const d = await this.cdp.send("DOM.describeNode", { objectId: p.value.objectId }).catch(() => undefined);
      out.push({ objectId: p.value.objectId, backendNodeId: d?.node?.backendNodeId, label: selector });
    }
    return out;
  }

  private async target(args: Args, what = "element"): Promise<Located> {
    if (typeof args.ref === "string" && args.ref) return this.resolveRef(args.ref);
    if (typeof args.selector === "string" && args.selector) {
      const found = await this.locateAll(args.selector);
      if (!found.length) throw new BrowserToolError(`no element matches ${JSON.stringify(args.selector)}. Take a snapshot to see what is on the page, or wait_for the element first.`);
      if (found.length > 1) {
        const list: string[] = [];
        for (const f of found.slice(0, 5)) {
          const desc = await this.describe(f);
          const ref = f.backendNodeId ? this.registerRef(f.backendNodeId, desc) : "";
          list.push(`  ${ref ? `[ref=${ref}] ` : ""}${desc}`);
        }
        throw new BrowserToolError(`selector ${JSON.stringify(args.selector)} matches ${found.length} elements; use a more specific selector or one of these refs:\n${list.join("\n")}`);
      }
      return found[0];
    }
    throw new BrowserToolError(`${what} needs ref (from snapshot) or selector${args.x !== undefined ? " (x,y coordinates are accepted by click, hover, drag and scroll)" : ""}`);
  }

  private registerRef(backendNodeId: number, desc: string): string {
    const ref = this.refFor(backendNodeId);
    if (!this.refs.has(ref)) this.refs.set(ref, { ref, backendNodeId, role: "element", name: desc, gen: this.generation });
    return ref;
  }

  private async describe(l: Located): Promise<string> {
    const r = await this.cdp.send("Runtime.callFunctionOn", { objectId: l.objectId, functionDeclaration: S.DESCRIBE_FN, returnByValue: true }, l.sessionId).catch(() => undefined);
    return r?.result?.value ?? l.label;
  }

  private async call<T = any>(l: Located, fn: string, args: unknown[] = []): Promise<T> {
    const r = await this.cdp.send("Runtime.callFunctionOn", { objectId: l.objectId, functionDeclaration: fn, arguments: args.map(value => ({ value })), returnByValue: true, awaitPromise: true, userGesture: true }, l.sessionId);
    if (r.exceptionDetails) throw new BrowserToolError(`page script failed: ${String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).split("\n")[0]}`);
    return r.result?.value as T;
  }

  // ------------------------------------------------------------ actionability

  private async waitActionable(l: Located, kind: string, args: Args, signal?: AbortSignal): Promise<{ x: number; y: number; box: number[] }> {
    const timeout = clampMs(args.timeout, this.deps.settings().actionTimeoutMs);
    const force = args.force === true;
    const end = Date.now() + timeout;
    const delays = [0, 50, 100, 250, 500];
    let last: any, previousBox = "", attempt = 0;
    for (;;) {
      this.throwIfDialog();
      last = await this.call(l, S.ACTIONABLE_FN, [kind, force]).catch(error => ({ state: "error", detail: error instanceof Error ? error.message : String(error) }));
      if (last.state === "ok" || last.state === "covered") {
        const frameId = l.frameId;
        if (frameId && l.sessionId) {
          const o = await this.frameOffset(frameId);
          if (o.x || o.y) last = { ...last, x: last.x + o.x, y: last.y + o.y, box: Array.isArray(last.box) ? [last.box[0] + o.x, last.box[1] + o.y, last.box[2], last.box[3]] : last.box };
        }
      }
      if (last.state === "ok") {
        const box = JSON.stringify(last.box);
        if (force || box === previousBox) return last;
        previousBox = box;
      } else previousBox = "";
      if (last.state === "detached" || (last.state === "error" && /stale|No node|Cannot find/i.test(String(last.detail)))) throw new BrowserToolError(`${l.label} is no longer on the page. Take a new snapshot and use the new ref.`);
      if (Date.now() >= end) break;
      await sleep(Math.min(delays[Math.min(attempt++, delays.length - 1)] || 25, Math.max(1, end - Date.now())), signal);
    }
    const desc = await this.describe(l);
    const why = ({
      notVisible: `${desc} is not visible (${last.detail ?? "hidden"}). Scroll it into view, open its container, or pass force:true`,
      disabled: `${desc} is disabled. Fill the required fields or wait for it to become enabled`,
      notEditable: `${desc} is not an editable field. Use a ref of an input, textarea, or contenteditable element`,
      covered: `${last.cover} intercepts pointer events at (${Math.round(last.x)}, ${Math.round(last.y)}). Close it (dialog, banner, menu) or pass force:true`,
      ok: `${desc} kept moving and never settled. Wait for animations to finish or pass force:true`,
      error: `could not check ${desc}: ${last.detail}`,
    } as Record<string, string>)[last.state] ?? `${desc} was not actionable (${last.state})`;
    throw new BrowserToolError(`timed out after ${timeout}ms: ${why}.`);
  }

  private throwIfDialog(): void {
    if (this.pendingDialog) throw new BrowserToolError(`A ${this.pendingDialog.type}() dialog is open: ${JSON.stringify(this.pendingDialog.message)}. Call handle_dialog with accept true or false first.`);
  }

  // ------------------------------------------------------------ input primitives

  /** Sends an input event; if the page opens a dialog the call would block forever, so race with the dialog. */
  private async input(method: string, params: Args, timeout = 8000): Promise<void> {
    let release!: () => void;
    const dialog = new Promise<void>(resolve => { release = resolve; this.dialogWaiters.add(resolve); });
    try { await Promise.race([this.cdp.send(method, params, undefined, timeout), dialog]); }
    finally { this.dialogWaiters.delete(release); }
  }

  private async mouse(x: number, y: number, o: { button?: string; clickCount?: number; modifiers?: number; move?: boolean }): Promise<void> {
    const base = { x, y, modifiers: o.modifiers ?? 0 };
    await this.input("Input.dispatchMouseEvent", { type: "mouseMoved", ...base, button: "none", buttons: 0 });
    if (o.move) return;
    const button = o.button ?? "left";
    const buttons = button === "left" ? 1 : button === "right" ? 2 : 4;
    const count = o.clickCount ?? 1;
    for (let i = 1; i <= count; i++) {
      await this.input("Input.dispatchMouseEvent", { type: "mousePressed", ...base, button, buttons, clickCount: i });
      await this.input("Input.dispatchMouseEvent", { type: "mouseReleased", ...base, button, buttons: 0, clickCount: i });
    }
  }

  private async key(spec: string): Promise<void> {
    let chord;
    try { chord = parseChord(spec); } catch (error) { throw new BrowserToolError(error instanceof Error ? error.message : String(error)); }
    for (const e of chordEvents(chord)) await this.input("Input.dispatchKeyEvent", e);
  }

  /** Registers navigation listeners BEFORE an action so no event is missed. */
  private watchNavigation(): NavWatch {
    const state: NavWatch = { started: false, commit: false, dom: false, load: false, stop: () => {} };
    const offs = [
      this.page.onEvent("start-nav", () => { state.started = true; }),
      this.page.onEvent("commit", () => { state.commit = true; }),
      this.page.onEvent("dom-ready", () => { state.dom = true; }),
      this.page.onEvent("load", () => { state.load = true; }),
      this.page.onEvent("fail", i => { if (i?.errorCode !== -3) state.fail = i; }),
    ];
    state.stop = () => { for (const o of offs) o(); };
    return state;
  }

  /** After an action: wait briefly for a navigation to begin; if one does, wait for it to reach domcontentloaded. Never a fixed sleep. */
  private async settle(nav: NavWatch, timeout: number, signal?: AbortSignal): Promise<boolean> {
    const until = Date.now() + 120;
    while (!nav.started && !nav.fail && Date.now() < until) await sleep(10, signal);
    if (!nav.started) return false;
    await this.navUntil(nav, "domcontentloaded", Math.min(timeout, 15_000), signal).catch(() => undefined);
    return true;
  }

  private async navUntil(nav: NavWatch, state: "commit" | "domcontentloaded" | "load" | "networkidle", timeout: number, signal?: AbortSignal): Promise<void> {
    const end = Date.now() + timeout;
    for (;;) {
      if (nav.fail) throw new BrowserToolError(`navigation failed: ${nav.fail.errorDescription ?? "unknown error"} (${nav.fail.url ?? this.page.url()}). Check the address and that the server is running.`);
      const reached = state === "commit" ? nav.commit : state === "domcontentloaded" ? nav.dom || nav.load : nav.load;
      if (reached) {
        // Chromium can commit its error page (and fire dom-ready/load) a moment before did-fail-load reaches us: give it a tick so a failed load is not reported as success.
        if (state !== "commit" && !nav.fail) await sleep(60, signal);
        if (nav.fail) continue;
        break;
      }
      if (Date.now() >= end) throw new BrowserToolError(`timed out after ${timeout}ms waiting for the page to reach ${state}. Use wait_for with a text or selector instead, or raise timeout.`);
      await sleep(10, signal);
    }
    if (state === "networkidle") {
      while (Date.now() < end) {
        if (this.capture.inflight <= 0 && Date.now() - this.capture.lastNetworkAt >= 500) return;
        await sleep(50, signal);
      }
      throw new BrowserToolError(`the network never went idle within ${timeout}ms (${this.capture.inflight} requests still in flight). Use wait_for with a text or selector, or load_state "load".`);
    }
  }

  /** wait_for load_state on the current page. */
  async waitLoad(state: "commit" | "domcontentloaded" | "load" | "networkidle", timeout: number, signal?: AbortSignal): Promise<void> {
    const nav = this.watchNavigation();
    try {
      if (!this.page.isLoading()) { nav.commit = nav.dom = nav.load = true; }
      await this.navUntil(nav, state, timeout, signal);
    } finally { nav.stop(); }
  }

  // ------------------------------------------------------------ public actions

  async exec(action: string, args: Args, signal?: AbortSignal): Promise<ActionResult> {
    await this.ensure();
    const t = (fallback = this.deps.settings().actionTimeoutMs) => clampMs(args.timeout, fallback);
    switch (action) {
      case "navigate": return this.navigate(args, signal);
      case "back": case "forward": case "reload": return this.history(action, args, signal);
      case "snapshot": return { text: await this.snapshot(args) };
      case "screenshot": return this.screenshot(args);
      case "get_text": return { text: await this.getText(args) };
      case "get_html": return { text: await this.getHtml(args) };
      case "find": return { text: await this.find(args) };
      case "click": return this.click(args, signal);
      case "hover": return this.hover(args, signal);
      case "drag": return this.drag(args, signal);
      case "scroll": return this.scroll(args, signal);
      case "type": return this.type(args, signal);
      case "fill": return this.fill(args, signal);
      case "fill_form": return this.fillForm(args, signal);
      case "press_key": return this.pressKey(args, signal);
      case "select_option": return this.selectOption(args, signal);
      case "check": case "uncheck": return this.check(action === "check", args, signal);
      case "upload_file": return this.upload(args, signal);
      case "handle_dialog": return this.handleDialog(args);
      case "wait_for": return this.waitFor(args, signal);
      case "evaluate": return { text: await this.evaluate(args) };
      case "storage": return { text: await this.storage(args) };
      case "console": return { text: this.consoleText(args) };
      case "network": return { text: formatNetwork(this.capture.readNetwork({ filter: args.filter, status: args.status, type: args.resource_type, limit: Math.min(LIMITS.networkRows, args.limit ?? LIMITS.networkRows), clear: args.clear === true })) };
      case "network_body": return { text: await this.networkBody(args) };
      case "emulate": return { text: await this.emulate(args) };
      case "pdf": throw new BrowserToolError("pdf is handled by the host");
      default: throw new BrowserToolError(`unknown action ${JSON.stringify(action)}`);
    }
    void t;
  }

  // ---- navigation
  private async navigate(args: Args, signal?: AbortSignal): Promise<ActionResult> {
    const url = String(arg(args.url, "url", "for navigate"));
    const timeout = clampMs(args.timeout, 30_000);
    const wait = (args.wait_until ?? "load") as "commit" | "domcontentloaded" | "load" | "networkidle";
    const nav = this.watchNavigation();
    try {
      this.onNavigated();
      this.page.load(url);
      await this.navUntil(nav, wait, timeout, signal);
    } finally { nav.stop(); }
    return { text: `Navigated to ${this.page.url()} ("${this.page.title()}")`, navigated: true };
  }
  private async history(action: "back" | "forward" | "reload", args: Args, signal?: AbortSignal): Promise<ActionResult> {
    const timeout = clampMs(args.timeout, 30_000);
    if (action === "back" && !this.page.canGoBack()) throw new BrowserToolError("there is no earlier page in this tab's history");
    if (action === "forward" && !this.page.canGoForward()) throw new BrowserToolError("there is no later page in this tab's history");
    const nav = this.watchNavigation();
    try {
      this.onNavigated();
      if (action === "back") this.page.back(); else if (action === "forward") this.page.forward(); else this.page.reload(args.hard === true);
      await this.navUntil(nav, "load", timeout, signal);
    } finally { nav.stop(); }
    return { text: `${action === "reload" ? "Reloaded" : action === "back" ? "Went back to" : "Went forward to"} ${this.page.url()}`, navigated: true };
  }

  // ---- observe
  async snapshot(args: Args, opts: { header?: boolean } = {}): Promise<string> {
    await this.ensure();
    const maxChars = Math.min(200_000, typeof args.max_chars === "number" ? args.max_chars : this.deps.settings().snapshotMaxChars);
    let scope: number | undefined;
    if (args.ref) scope = (await this.resolveRef(String(args.ref))).backendNodeId;
    await this.cdp.send("Accessibility.enable").catch(() => undefined);
    const tree = await this.cdp.send("Accessibility.getFullAXTree");
    const nodes: AxNode[] = tree.nodes ?? [];
    const frames = await this.frameTrees(nodes, 0, undefined);
    const wasScoped = scope !== undefined;
    if (!wasScoped) this.generation++;
    const out = buildSnapshot(nodes, { alloc: (id, kind) => this.refFor(id, kind), maxChars, depth: typeof args.depth === "number" ? args.depth : undefined, scope, frames });
    for (const r of out.refs) { this.refs.set(r.ref, { ...r, gen: this.generation }); if (r.ref.startsWith("f")) this.frameRefs.set(r.ref, r.backendNodeId); }
    const url = this.page.url();
    let body = out.text;
    if (!wasScoped && opts.header === false) {
      const diff = diffSnapshot(this.lastUrl === url ? this.lastLines : undefined, out.lines);
      body = diff.text;
    }
    if (!wasScoped) { this.lastLines = out.lines; this.lastUrl = url; }
    if (opts.header === false) return body;
    const lines = [`Page URL: ${url}`, `Page title: ${this.page.title()}`, `Tab id: ${this.tabId}`];
    if (this.pendingDialog) lines.push(`Open dialog: ${this.pendingDialog.type}() ${JSON.stringify(this.pendingDialog.message)} - call handle_dialog`);
    const errs = this.capture.newErrors();
    if (errs) lines.push(`New console errors since last snapshot: ${errs} (use console)`);
    if (this.pendingChooser) lines.push(`A file chooser is open (${this.pendingChooser.mode}) - call upload_file with paths`);
    return `${lines.join("\n")}\n\n${body || "(empty page)"}`;
  }

  private async frameTrees(nodes: AxNode[], depth: number, containing?: string): Promise<Map<number, AxNode[]>> {
    const map = new Map<number, AxNode[]>();
    if (depth > 2) return map;
    const frames = nodes.filter(n => ["Iframe", "IframePresentational"].includes(String(n.role?.value)) && n.backendDOMNodeId !== undefined).slice(0, 10);
    for (const f of frames) {
      try {
        const d = await this.cdp.send("DOM.describeNode", { backendNodeId: f.backendDOMNodeId }, containing ? this.frameSessions.get(containing) : undefined);
        const frameId: string | undefined = d?.node?.frameId ?? d?.node?.contentDocument?.frameId;
        if (!frameId) continue;
        let sessionId = this.frameSessions.get(frameId);
        let tree: { nodes?: AxNode[] } | undefined;
        if (!sessionId) tree = await this.cdp.send("Accessibility.getFullAXTree", { frameId }).catch(() => undefined);
        // The frame belongs to another process: its target attaches a moment after the page commits, so wait for it.
        if (!tree?.nodes?.length && !sessionId) sessionId = await this.waitForFrameSession(frameId, 1500);
        if (sessionId) tree = await this.cdp.send("Accessibility.getFullAXTree", {}, sessionId);
        if (!tree?.nodes) continue;
        this.frameOwners.set(frameId, { owner: f.backendDOMNodeId!, parent: containing });
        const inner: AxNode[] = tree.nodes.map((n: AxNode) => ({ ...n, nodeId: `${frameId}:${n.nodeId}`, parentId: n.parentId ? `${frameId}:${n.parentId}` : undefined, childIds: n.childIds?.map(c => `${frameId}:${c}`), frameId: n.frameId ?? frameId }));
        map.set(f.backendDOMNodeId!, inner);
        for (const [k, v] of await this.frameTrees(inner, depth + 1, frameId)) map.set(k, v);
      } catch { /* inaccessible frame: shown as [content not accessible] */ }
    }
    return map;
  }

  private async waitForFrameSession(frameId: string, timeoutMs: number): Promise<string | undefined> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const found = this.frameSessions.get(frameId);
      if (found || Date.now() >= end) return found;
      await sleep(50);
    }
  }

  /**
   * Where a cross-process frame's viewport starts in the top document. The page script that checks actionability can see through
   * same-process frames only (frameElement), so for a frame with its own CDP session the offset comes from the iframe element's box.
   */
  private async frameOffset(frameId: string, hops = 0): Promise<{ x: number; y: number }> {
    const owner = this.frameOwners.get(frameId);
    if (!owner || !this.frameSessions.has(frameId) || hops > 3) return { x: 0, y: 0 };
    // Same-process frames in between report box models in the coordinates of their local root, so skip to the nearest ancestor with a session.
    let ancestor = owner.parent;
    while (ancestor && !this.frameSessions.has(ancestor)) ancestor = this.frameOwners.get(ancestor)?.parent;
    const model = await this.cdp.send("DOM.getBoxModel", { backendNodeId: owner.owner }, ancestor ? this.frameSessions.get(ancestor) : undefined).catch(() => undefined);
    const quad: number[] | undefined = model?.model?.content;
    if (!quad || quad.length < 2) return { x: 0, y: 0 };
    const up = ancestor ? await this.frameOffset(ancestor, hops + 1) : { x: 0, y: 0 };
    return { x: quad[0] + up.x, y: quad[1] + up.y };
  }

  private async getText(args: Args): Promise<string> {
    const max = Math.min(LIMITS.text, args.max_chars ?? LIMITS.text);
    let text: string;
    if (args.ref || args.selector) text = await this.call(await this.target(args), S.TEXT_FN, [max]);
    else {
      const r = await this.cdp.send("Runtime.evaluate", { expression: `(document.body ? document.body.innerText : '').slice(0, ${max})`, returnByValue: true });
      text = r.result?.value ?? "";
    }
    return `${text}${text.length >= max ? `\n[... truncated at ${max} characters]` : ""}`.trim() || "(no text)";
  }
  private async getHtml(args: Args): Promise<string> {
    const outer = args.outer !== false;
    let html: string;
    if (args.ref || args.selector) html = await this.call(await this.target(args), S.HTML_FN, [outer, LIMITS.html + 1]);
    else html = (await this.cdp.send("Runtime.evaluate", { expression: `document.documentElement.outerHTML.slice(0, ${LIMITS.html + 1})`, returnByValue: true })).result?.value ?? "";
    return html.length > LIMITS.html ? `${html.slice(0, LIMITS.html)}\n[... truncated at ${LIMITS.html} characters]` : html;
  }
  private async find(args: Args): Promise<string> {
    const rows: string[] = [];
    if (args.selector) {
      for (const l of (await this.locateAll(args.selector)).slice(0, 20)) {
        const desc = await this.describe(l);
        rows.push(`${l.backendNodeId ? `[ref=${this.registerRef(l.backendNodeId, desc)}] ` : ""}${desc}`);
      }
    } else {
      await this.snapshot({ max_chars: 200_000 });
      const text = String(args.text ?? "").toLowerCase(), name = String(args.name ?? "").toLowerCase(), role = String(args.role ?? "").toLowerCase();
      if (!text && !name && !role) throw new BrowserToolError("find needs text, role, name or selector");
      for (const r of this.refs.values()) {
        if (r.role === "element") continue;
        if ((!role || r.role.toLowerCase() === role) && (!name || r.name.toLowerCase().includes(name)) && (!text || r.name.toLowerCase().includes(text))) rows.push(`[ref=${r.ref}] ${r.role} ${JSON.stringify(r.name)}`);
        if (rows.length >= 30) break;
      }
    }
    return rows.length ? rows.join("\n") : "No matching elements. Take a snapshot to see the page, or the content may not have loaded yet (wait_for).";
  }

  // ---- screenshots
  private async screenshot(args: Args): Promise<ActionResult> {
    const type = args.type ?? (args.ref || args.selector ? "element" : args.width ? "region" : "viewport");
    const format = args.format === "jpeg" ? "jpeg" : "png";
    const params: Args = { format, ...(format === "jpeg" ? { quality: Math.min(100, Math.max(1, Math.round(args.quality ?? 80))) } : {}), fromSurface: true };
    const metrics = await this.cdp.send("Page.getLayoutMetrics");
    const vp = metrics.cssVisualViewport ?? metrics.visualViewport ?? { clientWidth: 1280, clientHeight: 800, pageX: 0, pageY: 0, scale: 1 };
    let note = "";
    if (type === "full_page") {
      const size = metrics.cssContentSize ?? metrics.contentSize;
      params.captureBeyondViewport = true;
      params.clip = { x: 0, y: 0, width: Math.min(size.width, 8000), height: Math.min(size.height, 16_000), scale: 1 };
      note = `full page ${Math.round(params.clip.width)}x${Math.round(params.clip.height)}`;
    } else if (type === "element") {
      const l = await this.target(args, "screenshot element");
      const box = await this.call<number[] | undefined>(l, `function(){this.scrollIntoView({block:'center',inline:'center',behavior:'instant'});const r=this.getBoundingClientRect();return [r.left+scrollX,r.top+scrollY,r.width,r.height]}`);
      if (!box || box[2] < 1 || box[3] < 1) throw new BrowserToolError("the element has no visible area to capture; scroll it into view or take a viewport screenshot");
      params.clip = { x: box[0], y: box[1], width: Math.min(box[2], 8000), height: Math.min(box[3], 16_000), scale: 1 };
      params.captureBeyondViewport = true;
      note = `element ${Math.round(box[2])}x${Math.round(box[3])}`;
    } else if (type === "region") {
      const w = Number(args.width), h = Number(args.height);
      if (!(w > 0) || !(h > 0)) throw new BrowserToolError("region screenshots need x, y, width and height in viewport CSS pixels");
      params.clip = { x: Number(args.x ?? 0) + (vp.pageX ?? 0), y: Number(args.y ?? 0) + (vp.pageY ?? 0), width: Math.min(w, 8000), height: Math.min(h, 8000), scale: 1 };
      note = `region ${Math.round(w)}x${Math.round(h)} at (${Math.round(args.x ?? 0)}, ${Math.round(args.y ?? 0)})`;
    } else note = `viewport ${Math.round(vp.clientWidth)}x${Math.round(vp.clientHeight)}`;
    const shot = await this.cdp.send("Page.captureScreenshot", params, undefined, 30_000);
    const raw = Buffer.from(shot.data, "base64");
    const img = this.deps.processImage ? await this.deps.processImage(raw, { format, quality: params.quality ?? 80, maxEdge: LIMITS.screenshotEdge }) : { base64: shot.data, mime: `image/${format}` };
    return { text: `Screenshot (${note}) of ${this.page.url()}`, image: img };
  }

  // ---- act
  private async click(args: Args, signal?: AbortSignal): Promise<ActionResult> {
    const timeout = clampMs(args.timeout, this.deps.settings().actionTimeoutMs);
    const nav = this.watchNavigation();
    try {
      const opts = { button: args.button ?? "left", clickCount: args.click_count === 2 ? 2 : args.click_count === 3 ? 3 : 1, modifiers: modifierMask(args.modifiers) };
      let label: string;
      if (!args.ref && !args.selector && typeof args.x === "number" && typeof args.y === "number") {
        await this.mouse(args.x, args.y, opts); label = `(${Math.round(args.x)}, ${Math.round(args.y)})`;
      } else {
        const l = await this.target(args, "click");
        const p = await this.waitActionable(l, "click", args, signal);
        label = await this.describe(l);
        await this.mouse(p.x, p.y, opts);
      }
      const navigated = await this.settle(nav, timeout, signal);
      const dialog = this.pendingDialog ? ` A ${this.pendingDialog.type}() dialog opened: ${JSON.stringify(this.pendingDialog.message)} - call handle_dialog.` : "";
      return { text: `${opts.clickCount > 1 ? "Double-clicked" : opts.button === "right" ? "Right-clicked" : "Clicked"} ${label}.${navigated ? ` Page navigated to ${this.page.url()}.` : ""}${dialog}`, navigated };
    } finally { nav.stop(); }
  }
  private async hover(args: Args, signal?: AbortSignal): Promise<ActionResult> {
    if (!args.ref && !args.selector && typeof args.x === "number" && typeof args.y === "number") { await this.mouse(args.x, args.y, { move: true }); return { text: `Moved the pointer to (${Math.round(args.x)}, ${Math.round(args.y)}).` }; }
    const l = await this.target(args, "hover");
    const p = await this.waitActionable(l, "hover", args, signal);
    await this.mouse(p.x, p.y, { move: true });
    return { text: `Hovered ${await this.describe(l)}.` };
  }
  private async drag(args: Args, signal?: AbortSignal): Promise<ActionResult> {
    const start = args.ref || args.selector ? await this.waitActionable(await this.target(args, "drag source"), "drag", args, signal) : { x: arg(args.x, "x", "(or ref) for drag"), y: arg(args.y, "y", "(or ref) for drag") };
    const dest = args.to_ref ? await this.waitActionable(await this.resolveRef(args.to_ref), "hover", { ...args, force: true }, signal) : { x: arg(args.to_x, "to_x", "(or to_ref) for drag"), y: arg(args.to_y, "to_y", "(or to_ref) for drag") };
    this.dragIntercepted = undefined;
    await this.cdp.send("Input.setInterceptDrags", { enabled: true }).catch(() => undefined);
    try {
      await this.input("Input.dispatchMouseEvent", { type: "mouseMoved", x: start.x, y: start.y, button: "none", buttons: 0 });
      await this.input("Input.dispatchMouseEvent", { type: "mousePressed", x: start.x, y: start.y, button: "left", buttons: 1, clickCount: 1 });
      const steps = 6;
      for (let i = 1; i <= steps; i++) {
        const x = start.x + (dest.x - start.x) * i / steps, y = start.y + (dest.y - start.y) * i / steps;
        if (this.dragIntercepted) break;
        await this.input("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1 });
        await sleep(15, signal);
      }
      if (this.dragIntercepted) {
        const data = this.dragIntercepted;
        for (const type of ["dragEnter", "dragOver", "drop"]) await this.cdp.send("Input.dispatchDragEvent", { type, x: dest.x, y: dest.y, data });
        return { text: `Dragged from (${Math.round(start.x)}, ${Math.round(start.y)}) to (${Math.round(dest.x)}, ${Math.round(dest.y)}) (HTML5 drag and drop).` };
      }
      await this.input("Input.dispatchMouseEvent", { type: "mouseMoved", x: dest.x, y: dest.y, button: "left", buttons: 1 });
      await this.input("Input.dispatchMouseEvent", { type: "mouseReleased", x: dest.x, y: dest.y, button: "left", buttons: 0, clickCount: 1 });
      return { text: `Dragged from (${Math.round(start.x)}, ${Math.round(start.y)}) to (${Math.round(dest.x)}, ${Math.round(dest.y)}).` };
    } finally { await this.cdp.send("Input.setInterceptDrags", { enabled: false }).catch(() => undefined); }
  }
  private async scroll(args: Args, signal?: AbortSignal): Promise<ActionResult> {
    if (args.to === "top" || args.to === "bottom") {
      await this.cdp.send("Runtime.evaluate", { expression: `window.scrollTo(0, ${args.to === "top" ? 0 : "document.documentElement.scrollHeight"})` });
      return { text: `Scrolled to the ${args.to} of the page.` };
    }
    if (args.ref || args.selector) {
      const l = await this.target(args, "scroll");
      await this.call(l, S.SCROLL_INTO_VIEW_FN);
      return { text: `Scrolled ${await this.describe(l)} into view.` };
    }
    const m = await this.cdp.send("Page.getLayoutMetrics");
    const vp = m.cssVisualViewport ?? m.visualViewport ?? { clientWidth: 800, clientHeight: 600 };
    const x = typeof args.x === "number" ? args.x : vp.clientWidth / 2, y = typeof args.y === "number" ? args.y : vp.clientHeight / 2;
    await this.input("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: Number(args.dx ?? 0), deltaY: Number(args.dy ?? 400) });
    void signal;
    return { text: `Scrolled by (${Number(args.dx ?? 0)}, ${Number(args.dy ?? 400)}).` };
  }
  private async type(args: Args, signal?: AbortSignal): Promise<ActionResult> {
    const text = String(arg(args.text, "text", "for type"));
    const l = await this.target(args, "type");
    await this.waitActionable(l, "type", args, signal);
    await this.call(l, `function(){this.focus();}`);
    const delay = Math.min(LIMITS.maxTypeDelay, Math.max(0, Number(args.delay_ms ?? 0)));
    const nav = this.watchNavigation();
    try {
      for (const ch of text) {
        if (ch === "\n") await this.key("Enter");
        else if (/^[\x20-\x7e]$/.test(ch)) { for (const e of chordEvents(parseChord(ch === "+" ? "+" : ch))) await this.input("Input.dispatchKeyEvent", e); }
        else await this.input("Input.insertText", { text: ch });
        if (delay) await sleep(delay, signal);
      }
      if (args.submit) await this.key("Enter");
      const navigated = args.submit ? await this.settle(nav, 5000, signal) : false;
      return { text: `Typed ${text.length} characters into ${await this.describe(l).catch(() => "the element")}${args.submit ? " and pressed Enter" : ""}.`, navigated };
    } finally { nav.stop(); }
  }
  private async fill(args: Args, signal?: AbortSignal): Promise<ActionResult> {
    const value = String(args.value ?? args.text ?? "");
    const l = await this.target(args, "fill");
    await this.waitActionable(l, "fill", args, signal);
    const kind = await this.call<string>(l, S.FOCUS_SELECT_FN);
    if (/:(date|time|month|week|datetime-local|color|range)$/.test(kind)) await this.call(l, S.SET_VALUE_FN, [value]);
    else if (kind.startsWith("select:")) throw new BrowserToolError("this is a <select>; use select_option");
    else if (/:(checkbox|radio)$/.test(kind)) throw new BrowserToolError("this is a checkbox or radio; use check / uncheck");
    else {
      if (value === "") { await this.input("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 }); await this.input("Input.dispatchKeyEvent", { type: "keyUp", key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 }); }
      else await this.input("Input.insertText", { text: value });
      await this.call(l, S.FIRE_CHANGE_FN);
    }
    if (args.submit) await this.key("Enter");
    return { text: `Filled ${await this.describe(l).catch(() => "the element")} with ${value.length > 60 ? value.length + " characters" : JSON.stringify(value)}.` };
  }
  private async fillForm(args: Args, signal?: AbortSignal): Promise<ActionResult> {
    const fields = Array.isArray(args.fields) ? args.fields : [];
    if (!fields.length) throw new BrowserToolError("fill_form needs fields: [{ref, value}] or [{ref, checked}]");
    const out: string[] = [];
    for (const f of fields.slice(0, 40)) {
      const r = f.checked !== undefined ? await this.check(f.checked !== false, { ref: f.ref, timeout: args.timeout }, signal) : await this.fill({ ref: f.ref, value: f.value, timeout: args.timeout }, signal);
      out.push(r.text);
    }
    return { text: out.join("\n") };
  }
  private async pressKey(args: Args, signal?: AbortSignal): Promise<ActionResult> {
    const key = String(arg(args.key, "key", "for press_key (for example Enter or Control+A)"));
    if (args.ref || args.selector) { const l = await this.target(args); await this.waitActionable(l, "type", { ...args, force: true }, signal); await this.call(l, `function(){this.focus();}`); }
    const nav = this.watchNavigation();
    try {
      await this.key(key);
      const navigated = await this.settle(nav, 5000, signal);
      return { text: `Pressed ${key}.${navigated ? ` Page navigated to ${this.page.url()}.` : ""}`, navigated };
    } finally { nav.stop(); }
  }
  private async selectOption(args: Args, signal?: AbortSignal): Promise<ActionResult> {
    const values = (Array.isArray(args.values) ? args.values : args.value !== undefined ? [args.value] : []).map(String);
    if (!values.length) throw new BrowserToolError("select_option needs values: [\"option value or label\"]");
    const l = await this.target(args, "select_option");
    await this.waitActionable(l, "select", args, signal);
    const r = await this.call<{ error?: string; picked?: string[] }>(l, S.SELECT_OPTION_FN, [values]);
    if (r.error) throw new BrowserToolError(r.error);
    return { text: `Selected ${JSON.stringify(r.picked)} in ${await this.describe(l)}.` };
  }
  private async check(on: boolean, args: Args, signal?: AbortSignal): Promise<ActionResult> {
    const l = await this.target(args, on ? "check" : "uncheck");
    const now = await this.call<boolean>(l, S.CHECKED_FN);
    if (now === on) return { text: `${await this.describe(l)} is already ${on ? "checked" : "unchecked"}.` };
    const p = await this.waitActionable(l, "check", args, signal);
    await this.mouse(p.x, p.y, {});
    const after = await this.call<boolean>(l, S.CHECKED_FN);
    if (after !== on) throw new BrowserToolError(`clicked ${await this.describe(l)} but it is still ${after ? "checked" : "unchecked"} (a radio button cannot be unchecked, or the page reverted it).`);
    return { text: `${on ? "Checked" : "Unchecked"} ${await this.describe(l)}.` };
  }
  private async upload(args: Args, signal?: AbortSignal): Promise<ActionResult> {
    const paths: string[] = Array.isArray(args.paths) ? args.paths.map(String) : [];
    if (!paths.length) throw new BrowserToolError("upload_file needs paths: [\"/absolute/path/to/file\"]");
    // The real paths the host approved are what the page gets, so a link swapped after the check cannot redirect the upload.
    const files: string[] = [];
    const workspaceRoot = typeof args.workspace_root === "string" && args.workspace_root ? args.workspace_root : undefined;
    for (const p of paths) {
      const checked = this.deps.resolveUpload ? await this.deps.resolveUpload(p, workspaceRoot) : { problem: "upload_file is not available here" };
      if ("problem" in checked) throw new BrowserToolError(checked.problem);
      files.push(checked.path);
    }
    let l: Located | undefined;
    if (args.ref || args.selector) l = await this.target(args, "upload_file");
    else if (this.pendingChooser?.backendNodeId) l = await this.resolveNode(this.pendingChooser.backendNodeId, "file chooser input");
    if (!l) throw new BrowserToolError("no file input to fill. Pass the ref of an <input type=file> from the snapshot, or click the upload button first so a file chooser opens.");
    await this.cdp.send("DOM.setFileInputFiles", { files, objectId: l.objectId }, l.sessionId);
    this.pendingChooser = undefined;
    void signal;
    return { text: `Attached ${paths.length} file(s) to ${await this.describe(l)}.` };
  }
  private async handleDialog(args: Args): Promise<ActionResult> {
    if (!this.pendingDialog) throw new BrowserToolError("no JavaScript dialog is open in this tab");
    const d = this.pendingDialog;
    await this.cdp.send("Page.handleJavaScriptDialog", { accept: args.accept !== false, ...(typeof args.prompt_text === "string" ? { promptText: args.prompt_text } : {}) });
    this.pendingDialog = undefined;
    return { text: `${args.accept !== false ? "Accepted" : "Dismissed"} the ${d.type}() dialog: ${JSON.stringify(d.message)}.` };
  }

  // ---- wait
  private async waitFor(args: Args, signal?: AbortSignal): Promise<ActionResult> {
    const { text, text_gone, selector, url, load_state, time_ms } = args;
    if (!text && !text_gone && !selector && !url && !load_state && time_ms === undefined) throw new BrowserToolError("wait_for needs at least one of: text, text_gone, selector, url, load_state, time_ms");
    const timeout = clampMs(args.timeout, 30_000);
    if (time_ms !== undefined && !text && !text_gone && !selector && !url && !load_state) {
      const ms = Math.min(LIMITS.maxWait, Math.max(0, Number(time_ms)));
      await sleep(ms, signal);
      return { text: `Waited ${ms}ms.` };
    }
    const end = Date.now() + timeout;
    if (load_state) await this.waitLoad(load_state, timeout, signal);
    const urlRe = url ? globToRegExp(String(url)) : undefined;
    let last = "";
    for (let i = 0; ; i++) {
      this.throwIfDialog();
      const parts: string[] = [];
      let ok = true;
      if (urlRe) { const now = this.page.url(); if (urlRe.test(now)) parts.push(`url matches ${url}`); else { ok = false; last = `url is ${now}`; } }
      if (text || text_gone || selector) {
        const r = await this.cdp.send("Runtime.evaluate", { expression: `${S.WAIT_PROBE}(${JSON.stringify(text ?? "")},${JSON.stringify(text_gone ?? "")},${JSON.stringify(selector ?? "")})`, returnByValue: true }).catch(() => undefined);
        const v = r?.result?.value ?? {};
        if (v.selectorError) throw new BrowserToolError(`wait_for selector is invalid: ${v.selectorError}`);
        if (text) { if (v.text) parts.push(`text ${JSON.stringify(text)} appeared`); else { ok = false; last = `text ${JSON.stringify(text)} not found`; } }
        if (text_gone) { if (v.gone) parts.push(`text ${JSON.stringify(text_gone)} is gone`); else { ok = false; last = `text ${JSON.stringify(text_gone)} still present`; } }
        if (selector) { if (v.selector) parts.push(`${selector} is visible`); else { ok = false; last = `${selector} not visible`; } }
      }
      if (ok) return { text: `Condition met: ${parts.join(", ") || "load state reached"}.` };
      if (Date.now() >= end) throw new BrowserToolError(`timed out after ${timeout}ms waiting: ${last}. Take a snapshot to see the current page; the condition may need different text, or raise timeout.`);
      await sleep(i < 4 ? 50 : i < 10 ? 100 : 250, signal);
    }
  }

  // ---- script, state
  private async evaluate(args: Args): Promise<string> {
    const expr = String(arg(args.expression, "expression", "for evaluate (JS expression or function source)"));
    const isFn = /^\s*(async\s+)?(function\b|\(?[\w$,\s{}[\]=.]*\)?\s*=>)/.test(expr);
    let result: any;
    if (args.ref || args.selector) {
      const l = await this.target(args);
      result = await this.cdp.send("Runtime.callFunctionOn", { objectId: l.objectId, functionDeclaration: isFn ? expr : `function(){ return (${expr}); }`, arguments: (Array.isArray(args.args) ? args.args : []).map((value: unknown) => ({ value })), returnByValue: true, awaitPromise: true, userGesture: true }, l.sessionId);
    } else {
      const expression = isFn ? `(${expr})(...${JSON.stringify(args.args ?? [])})` : expr;
      result = await this.cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    }
    if (result.exceptionDetails) throw new BrowserToolError(`evaluate threw: ${String(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text).split("\n").slice(0, 3).join(" | ")}`);
    const value = result.result;
    if (value?.type === "undefined") return "undefined";
    const text = value?.value !== undefined ? (typeof value.value === "string" ? value.value : JSON.stringify(value.value, null, 2)) : (value?.description ?? String(value?.type));
    return text.length > LIMITS.evaluate ? `${text.slice(0, LIMITS.evaluate)}\n[... truncated at ${LIMITS.evaluate} characters]` : text;
  }
  private async storage(args: Args): Promise<string> {
    const op = String(args.op ?? "get");
    const kind = args.kind === "session" ? "session" : "local";
    if (op === "set" && args.key_name === undefined) throw new BrowserToolError("storage set needs key_name and value");
    const r = await this.cdp.send("Runtime.evaluate", { expression: `${S.STORAGE_FN}(${JSON.stringify(kind)},${JSON.stringify(op)},${JSON.stringify(args.key_name ?? "")},${JSON.stringify(String(args.value ?? ""))})`, returnByValue: true });
    if (r.exceptionDetails) throw new BrowserToolError(`storage failed: ${String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).split("\n")[0]} (the page may not allow ${kind}Storage, for example about:blank)`);
    const v = r.result?.value;
    return v === null ? "(not set)" : typeof v === "string" ? v : JSON.stringify(v, null, 2);
  }
  private consoleText(args: Args): string {
    return formatConsole(this.capture.readConsole({ level: args.level, since: args.since, limit: Math.min(LIMITS.consoleRows, args.limit ?? LIMITS.consoleRows), clear: args.clear === true }));
  }
  private async networkBody(args: Args): Promise<string> {
    const id = String(arg(args.request_id, "request_id", "(from the network action)"));
    let body: { body: string; base64Encoded: boolean };
    try { body = await this.cdp.send("Network.getResponseBody", { requestId: id }); }
    catch { throw new BrowserToolError(`no stored response body for ${id}: it may be too old, still loading, or a redirect. Call network to list current requests.`); }
    if (body.base64Encoded) return `[binary response, ${Math.round(body.body.length * 3 / 4)} bytes]`;
    return body.body.length > LIMITS.body ? `${body.body.slice(0, LIMITS.body)}\n[... truncated at ${LIMITS.body} characters]` : body.body;
  }

  // ---- emulation
  private async emulate(args: Args): Promise<string> {
    const notes: string[] = [];
    if (args.reset) {
      await this.resetEmulation();
      return "Emulation reset.";
    }
    const dev = args.device ? deviceByName(String(args.device)) : undefined;
    if (args.device && !dev) throw new BrowserToolError(`unknown device ${JSON.stringify(args.device)}. Available: ${DEVICE_NAMES.join(", ")}`);
    const vp = args.viewport ?? (dev ? { width: dev.width, height: dev.height, device_scale_factor: dev.scale, mobile: dev.mobile, touch: dev.mobile } : undefined);
    if (vp) {
      const width = Math.min(4000, Math.max(100, Math.round(vp.width))), height = Math.min(4000, Math.max(100, Math.round(vp.height)));
      await this.cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: vp.device_scale_factor ?? 1, mobile: vp.mobile === true });
      await this.cdp.send("Emulation.setTouchEmulationEnabled", { enabled: vp.touch === true || vp.mobile === true });
      this.emulation.viewport = true; notes.push(`viewport ${width}x${height}${vp.mobile ? " mobile" : ""}`);
    }
    const ua = args.user_agent ?? dev?.userAgent;
    if (ua) {
      await this.cdp.send("Emulation.setUserAgentOverride", { userAgent: String(ua).slice(0, 1000).replace(/[\r\n]/g, ""), ...(args.locale ? { acceptLanguage: String(args.locale) } : {}) });
      this.emulation.ua = true; notes.push("user agent");
    }
    if (args.geolocation) { await this.cdp.send("Emulation.setGeolocationOverride", { latitude: Number(args.geolocation.lat), longitude: Number(args.geolocation.lon), accuracy: Number(args.geolocation.accuracy ?? 100) }); this.emulation.geo = true; notes.push("geolocation"); }
    if (args.timezone) { try { await this.cdp.send("Emulation.setTimezoneOverride", { timezoneId: String(args.timezone) }); } catch { throw new BrowserToolError(`unknown timezone ${JSON.stringify(args.timezone)}; use an IANA name such as Europe/Berlin`); } this.emulation.tz = true; notes.push(`timezone ${args.timezone}`); }
    if (args.locale) { await this.cdp.send("Emulation.setLocaleOverride", { locale: String(args.locale) }).catch(() => undefined); this.emulation.locale = true; notes.push(`locale ${args.locale}`); }
    if (args.color_scheme || args.reduced_motion !== undefined) {
      const features = [] as { name: string; value: string }[];
      if (args.color_scheme) features.push({ name: "prefers-color-scheme", value: args.color_scheme === "no-preference" ? "" : String(args.color_scheme) });
      if (args.reduced_motion !== undefined) features.push({ name: "prefers-reduced-motion", value: args.reduced_motion ? "reduce" : "no-preference" });
      await this.cdp.send("Emulation.setEmulatedMedia", { features }); this.emulation.media = true; notes.push(features.map(f => `${f.name}=${f.value || "none"}`).join(", "));
    }
    if (args.offline !== undefined || args.network !== undefined) {
      const preset = typeof args.network === "string" ? NETWORK_PRESETS[args.network] : args.network;
      if (typeof args.network === "string" && !preset && args.network !== "none") throw new BrowserToolError(`unknown network preset ${JSON.stringify(args.network)}; use none, slow3g, fast3g, 4g or {latency, down, up}`);
      const conditions = { offline: args.offline === true, latency: Number(preset?.latency ?? 0), downloadThroughput: preset && preset.down > 0 ? Number(preset.down) * 1024 / 8 : -1, uploadThroughput: preset && preset.up > 0 ? Number(preset.up) * 1024 / 8 : -1 };
      await this.cdp.send("Network.emulateNetworkConditions", conditions); this.emulation.net = true; notes.push(args.offline ? "offline" : `network ${typeof args.network === "string" ? args.network : "custom"}`);
    }
    if (args.cpu_slowdown !== undefined) { await this.cdp.send("Emulation.setCPUThrottlingRate", { rate: Math.min(20, Math.max(1, Number(args.cpu_slowdown))) }); this.emulation.cpu = true; notes.push(`CPU x${args.cpu_slowdown}`); }
    if (!notes.length) throw new BrowserToolError("emulate needs one of: viewport, device, user_agent, geolocation, timezone, locale, color_scheme, reduced_motion, offline, network, cpu_slowdown, reset");
    return `Emulating: ${notes.join("; ")}. Reload the page if it already read these values. Use emulate {reset:true} to undo.`;
  }
  async resetEmulation(): Promise<void> {
    const sends: [string, Args][] = [["Emulation.clearDeviceMetricsOverride", {}], ["Emulation.setTouchEmulationEnabled", { enabled: false }], ["Emulation.setUserAgentOverride", { userAgent: "" }], ["Emulation.clearGeolocationOverride", {}], ["Emulation.setTimezoneOverride", { timezoneId: "" }], ["Emulation.setLocaleOverride", {}], ["Emulation.setEmulatedMedia", { features: [] }], ["Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }], ["Emulation.setCPUThrottlingRate", { rate: 1 }]];
    if (Object.keys(this.emulation).length === 0) return;
    for (const [m, p] of sends) await this.cdp.send(m, p).catch(() => undefined);
    this.emulation = {};
  }

  // ---- helpers for the host
  async printToPdf(args: Args): Promise<Buffer> {
    await this.ensure();
    if (this.deps.printToPdf) return this.deps.printToPdf(args);
    const r = await this.cdp.send("Page.printToPDF", { landscape: args.landscape === true, printBackground: args.print_background !== false, ...(typeof args.page_ranges === "string" ? { pageRanges: args.page_ranges } : {}), preferCSSPageSize: true }, undefined, 60_000);
    return Buffer.from(r.data, "base64");
  }
  /** Re-find an element by selectors from a stored payload and give it a ref. */
  async refFromSelectors(selectors: string[]): Promise<{ ref: string; how: string } | undefined> {
    await this.ensure();
    for (const sel of selectors) {
      if (!sel) continue;
      const found = await this.locateAll(sel).catch(() => []);
      if (found.length === 1 && found[0].backendNodeId) return { ref: this.registerRef(found[0].backendNodeId, await this.describe(found[0])), how: sel };
    }
    return undefined;
  }
  async evalValue<T = unknown>(expression: string): Promise<T | undefined> {
    await this.ensure();
    const r = await this.cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    return r.result?.value as T | undefined;
  }
}
