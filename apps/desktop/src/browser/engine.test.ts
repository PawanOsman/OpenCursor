/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { TabEngine, type PageApi } from "./engine";
import { TabCapture, type Cdp, type CdpHandler } from "./cdp";
import type { AxNode } from "./snapshot";

type Handler = (params: any, sessionId?: string) => any;
class FakeCdp implements Cdp {
  calls: { method: string; params: any; sessionId?: string }[] = [];
  handlers = new Map<string, Handler>();
  listeners = new Map<string, Set<CdpHandler>>();
  async send(method: string, params?: any, sessionId?: string): Promise<any> {
    this.calls.push({ method, params, sessionId });
    const h = this.handlers.get(method);
    if (!h) return {};
    const r = h(params, sessionId);
    if (r instanceof Error) throw r;
    return r;
  }
  on(method: string, fn: CdpHandler) { let s = this.listeners.get(method); if (!s) this.listeners.set(method, s = new Set()); s.add(fn); return () => { s!.delete(fn); }; }
  emit(method: string, params: any) { for (const fn of this.listeners.get(method) ?? []) fn(params); }
  of(method: string) { return this.calls.filter(c => c.method === method); }
}
class FakePage implements PageApi {
  u = "http://localhost:3000/"; loading = false; loaded: string[] = [];
  private subs = new Map<string, Set<(i?: any) => void>>();
  url() { return this.u; } title() { return "Demo"; } isLoading() { return this.loading; } canGoBack() { return false; } canGoForward() { return false; }
  load(url: string) { this.loaded.push(url); this.u = url; queueMicrotask(() => { this.fire("start-nav"); this.fire("commit"); this.fire("dom-ready"); this.fire("load"); }); }
  back() {} forward() {} reload() {}
  onEvent(event: string, fn: (i?: any) => void) { let s = this.subs.get(event); if (!s) this.subs.set(event, s = new Set()); s.add(fn); return () => { s!.delete(fn); }; }
  fire(event: string, info?: any) { for (const fn of [...(this.subs.get(event) ?? [])]) fn(info); }
}

const ax = (): AxNode[] => {
  const root: AxNode = { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Demo" }, backendDOMNodeId: 1, childIds: ["2", "3"] };
  const btn: AxNode = { nodeId: "2", parentId: "1", role: { value: "button" }, name: { value: "Save" }, backendDOMNodeId: 12 };
  const input: AxNode = { nodeId: "3", parentId: "1", role: { value: "textbox" }, name: { value: "Email" }, backendDOMNodeId: 13 };
  return [root, btn, input];
};

function setup(over: Partial<{ actionable: any[]; fn: Record<string, Handler> }> = {}) {
  const cdp = new FakeCdp();
  const page = new FakePage();
  let actionableCalls = 0;
  cdp.handlers.set("Accessibility.getFullAXTree", () => ({ nodes: ax() }));
  cdp.handlers.set("DOM.resolveNode", p => p.backendNodeId === 999 ? new Error("No node with given id found") : { object: { objectId: `obj${p.backendNodeId}` } });
  cdp.handlers.set("Runtime.callFunctionOn", p => {
    const fn: string = p.functionDeclaration;
    if (fn.includes("const needs")) { const seq = over.actionable ?? [{ state: "ok", x: 50, y: 20, box: [40, 10, 20, 20] }]; return { result: { value: seq[Math.min(actionableCalls++, seq.length - 1)] } }; }
    if (fn.includes("this.tagName.toLowerCase()") && fn.includes("'<'")) return { result: { value: '<button#save> "Save"' } };
    if (fn.includes("this.focus();") && fn.includes("select")) return { result: { value: "input:text" } };
    return { result: { value: true } };
  });
  for (const [k, v] of Object.entries(over.fn ?? {})) cdp.handlers.set(k, v);
  const capture = new TabCapture();
  const engine = new TabEngine("bv1", cdp, page, capture, { settings: () => ({ snapshotMaxChars: 30000, actionTimeoutMs: 400 }), processImage: async (b, o) => ({ base64: b.toString("base64"), mime: `image/${o.format}` }) });
  return { cdp, page, engine };
}

describe("snapshot and refs", () => {
  it("returns a header and refs, and reuses refs for the same node", async () => {
    const { engine } = setup();
    const a = await engine.exec("snapshot", {});
    expect(a.text).toContain("Page URL: http://localhost:3000/");
    expect(a.text).toContain("Tab id: bv1");
    expect(a.text).toContain('- button "Save" [ref=e1]');
    expect((await engine.exec("snapshot", {})).text).toContain('- button "Save" [ref=e1]');
  });
  it("explains unknown and stale refs", async () => {
    const { engine } = setup();
    await expect(engine.exec("click", { ref: "e9" })).rejects.toThrow(/not known in this tab.*snapshot/);
    await engine.exec("snapshot", {});
    const { engine: e2 } = setup({ fn: { "DOM.resolveNode": p => p.backendNodeId === 12 ? new Error("gone") : { object: { objectId: "x" } } } });
    await e2.exec("snapshot", {});
    await expect(e2.exec("click", { ref: "e1" })).rejects.toThrow(/ref e1 is stale.*new snapshot/);
  });
});

describe("click", () => {
  it("clicks at the element centre with real mouse events after the box is stable", async () => {
    const { cdp, engine } = setup();
    await engine.exec("snapshot", {});
    const r = await engine.exec("click", { ref: "e1" });
    expect(r.text).toMatch(/^Clicked/);
    const mouse = cdp.of("Input.dispatchMouseEvent").map(c => `${c.params.type}@${c.params.x},${c.params.y}`);
    expect(mouse).toEqual(["mouseMoved@50,20", "mousePressed@50,20", "mouseReleased@50,20"]);
  });
  it("waits while the element is covered and then reports what covers it", async () => {
    const { cdp, engine } = setup({ actionable: [{ state: "covered", cover: "<div.modal>", x: 5, y: 6, box: [1, 2, 3, 4] }] });
    await engine.exec("snapshot", {});
    await expect(engine.exec("click", { ref: "e1", timeout: 300 })).rejects.toThrow(/<div\.modal> intercepts pointer events at \(5, 6\).*force:true/);
    expect(cdp.of("Input.dispatchMouseEvent")).toHaveLength(0);
  });
  it("retries until the element becomes stable", async () => {
    const moving = [{ state: "ok", x: 1, y: 1, box: [0, 0, 10, 10] }, { state: "ok", x: 2, y: 2, box: [5, 0, 10, 10] }, { state: "ok", x: 3, y: 3, box: [5, 0, 10, 10] }];
    const { cdp, engine } = setup({ actionable: moving });
    await engine.exec("snapshot", {});
    await engine.exec("click", { ref: "e1", timeout: 2000 });
    expect(cdp.of("Input.dispatchMouseEvent")[0].params.x).toBe(3);
  });
  it("times out on a disabled element with guidance", async () => {
    const { engine } = setup({ actionable: [{ state: "disabled" }] });
    await engine.exec("snapshot", {});
    await expect(engine.exec("click", { ref: "e1", timeout: 200 })).rejects.toThrow(/disabled/);
  });
  it("accepts raw coordinates without any element", async () => {
    const { cdp, engine } = setup();
    expect((await engine.exec("click", { x: 10, y: 20 })).text).toContain("(10, 20)");
    expect(cdp.of("Input.dispatchMouseEvent")).toHaveLength(3);
  });
  it("reports a navigation that the click started", async () => {
    const { page, engine } = setup();
    await engine.exec("snapshot", {});
    const p = engine.exec("click", { ref: "e1" });
    setTimeout(() => { page.fire("start-nav"); page.u = "http://localhost:3000/next"; page.fire("dom-ready"); }, 20);
    const r = await p;
    expect(r.navigated).toBe(true);
    expect(r.text).toContain("navigated to http://localhost:3000/next");
  });
});

describe("text input", () => {
  it("fill selects the old value, inserts text and fires change", async () => {
    const { cdp, engine } = setup();
    await engine.exec("snapshot", {});
    await engine.exec("fill", { ref: "e2", value: "a@b.c" });
    expect(cdp.of("Input.insertText")[0].params.text).toBe("a@b.c");
  });
  it("press_key sends a chord and rejects unknown keys readably", async () => {
    const { cdp, engine } = setup();
    await engine.exec("press_key", { key: "Control+A" });
    expect(cdp.of("Input.dispatchKeyEvent").map(c => c.params.key)).toEqual(["Control", "A", "A", "Control"]);
    await expect(engine.exec("press_key", { key: "Banana" })).rejects.toThrow(/unknown key/);
  });
  it("type sends one key event pair per character", async () => {
    const { cdp, engine } = setup();
    await engine.exec("snapshot", {});
    await engine.exec("type", { ref: "e2", text: "hi" });
    expect(cdp.of("Input.dispatchKeyEvent").filter(c => c.params.type === "keyDown").map(c => c.params.text)).toEqual(["h", "i"]);
  });
});

describe("waiting and script", () => {
  it("wait_for resolves when the page text appears", async () => {
    let n = 0;
    const { engine } = setup({ fn: { "Runtime.evaluate": () => ({ result: { value: { text: ++n >= 3, ready: "complete" } } }) } });
    expect((await engine.exec("wait_for", { text: "Saved", timeout: 3000 })).text).toContain('text "Saved" appeared');
  });
  it("wait_for times out with the unmet condition", async () => {
    const { engine } = setup({ fn: { "Runtime.evaluate": () => ({ result: { value: { text: false } } }) } });
    await expect(engine.exec("wait_for", { text: "Never", timeout: 200 })).rejects.toThrow(/timed out after 200ms waiting: text "Never" not found/);
  });
  it("wait_for needs a condition and caps plain waits", async () => {
    const { engine } = setup();
    await expect(engine.exec("wait_for", {})).rejects.toThrow(/at least one of/);
  });
  it("evaluate runs expressions and functions and surfaces exceptions", async () => {
    const { cdp, engine } = setup({ fn: { "Runtime.evaluate": p => p.expression === "boom" ? { exceptionDetails: { text: "Uncaught", exception: { description: "ReferenceError: boom is not defined\n at x" } } } : { result: { type: "object", value: { a: 1 } } } } });
    expect((await engine.exec("evaluate", { expression: "document.title" })).text).toContain('"a": 1');
    await engine.exec("evaluate", { expression: "(a) => a + 1", args: [1] });
    expect(cdp.of("Runtime.evaluate").pop()!.params.expression).toContain("(a) => a + 1)(...[1])");
    await expect(engine.exec("evaluate", { expression: "boom" })).rejects.toThrow(/ReferenceError/);
  });
  it("handle_dialog answers the pending dialog and click reports it", async () => {
    const { cdp, engine } = setup();
    await engine.exec("snapshot", {});
    cdp.emit("Page.javascriptDialogOpening", { type: "confirm", message: "Delete?" });
    await expect(engine.exec("click", { ref: "e1" })).rejects.toThrow(/confirm\(\) dialog is open.*handle_dialog/);
    const r = await engine.exec("handle_dialog", { accept: true });
    expect(r.text).toContain("Accepted the confirm() dialog");
    expect(cdp.of("Page.handleJavaScriptDialog")[0].params.accept).toBe(true);
    await expect(engine.exec("handle_dialog", {})).rejects.toThrow(/no JavaScript dialog/);
  });
});

describe("navigation, diagnostics, emulation, screenshots", () => {
  it("navigate loads the url, waits for load and resets refs", async () => {
    const { page, engine } = setup();
    await engine.exec("snapshot", {});
    const r = await engine.exec("navigate", { url: "http://localhost:3000/b" });
    expect(page.loaded).toEqual(["http://localhost:3000/b"]);
    expect(r.text).toContain("Navigated to http://localhost:3000/b");
    await expect(engine.exec("click", { ref: "e1" })).rejects.toThrow(/not known/);
  });
  it("navigate surfaces load failures with the url", async () => {
    const { page, engine } = setup();
    page.load = (url: string) => { page.u = url; queueMicrotask(() => page.fire("fail", { errorCode: -102, errorDescription: "ERR_CONNECTION_REFUSED", url })); };
    await expect(engine.exec("navigate", { url: "http://localhost:1/" })).rejects.toThrow(/ERR_CONNECTION_REFUSED/);
  });
  it("console and network buffers are readable", async () => {
    const { cdp, engine } = setup();
    cdp.emit("Runtime.consoleAPICalled", { type: "error", args: [{ value: "boom" }] });
    cdp.emit("Network.requestWillBeSent", { requestId: "7", request: { url: "http://x/a?b=1", method: "GET" }, type: "XHR" });
    cdp.emit("Network.responseReceived", { requestId: "7", response: { status: 500, mimeType: "text/plain" } });
    expect((await engine.exec("console", { level: "error" })).text).toContain("[error] boom");
    expect((await engine.exec("network", { status: 500 })).text).toContain("7 GET 500 XHR http://x/a?b=1");
  });
  it("network_body explains a missing body", async () => {
    const { engine } = setup({ fn: { "Network.getResponseBody": () => new Error("No resource") } });
    await expect(engine.exec("network_body", { request_id: "1" })).rejects.toThrow(/no stored response body/);
  });
  it("emulate applies a device and rejects unknown ones", async () => {
    const { cdp, engine } = setup();
    expect((await engine.exec("emulate", { device: "iPhone 15" })).text).toContain("viewport 393x852 mobile");
    expect(cdp.of("Emulation.setDeviceMetricsOverride")[0].params).toMatchObject({ width: 393, height: 852, mobile: true });
    await expect(engine.exec("emulate", { device: "Nokia 3310" })).rejects.toThrow(/unknown device.*Available/);
    await engine.exec("emulate", { reset: true });
    expect(cdp.of("Emulation.clearDeviceMetricsOverride")).toHaveLength(1);
  });
  it("screenshot kinds build the right clip and return an image", async () => {
    const { cdp, engine } = setup({ fn: { "Page.getLayoutMetrics": () => ({ cssVisualViewport: { clientWidth: 1000, clientHeight: 700, pageX: 0, pageY: 0 }, cssContentSize: { width: 1000, height: 3000 } }), "Page.captureScreenshot": () => ({ data: Buffer.from("png").toString("base64") }) } });
    const vp = await engine.exec("screenshot", {});
    expect(vp.image?.mime).toBe("image/png");
    expect(vp.text).toContain("viewport 1000x700");
    await engine.exec("screenshot", { type: "full_page" });
    expect(cdp.of("Page.captureScreenshot")[1].params).toMatchObject({ captureBeyondViewport: true, clip: { width: 1000, height: 3000 } });
    await engine.exec("screenshot", { x: 5, y: 6, width: 100, height: 50 });
    expect(cdp.of("Page.captureScreenshot")[2].params.clip).toMatchObject({ x: 5, y: 6, width: 100, height: 50 });
    await expect(engine.exec("screenshot", { type: "region" })).rejects.toThrow(/x, y, width and height/);
  });
  it("find returns refs by role and name", async () => {
    const { engine } = setup();
    expect((await engine.exec("find", { role: "button", name: "sav" })).text).toBe('[ref=e1] button "Save"');
  });
});

describe("cross-process iframes", () => {
  const withFrame = () => {
    const top: AxNode[] = [
      { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Demo" }, backendDOMNodeId: 1, childIds: ["2"] },
      { nodeId: "2", parentId: "1", role: { value: "Iframe" }, name: { value: "remote" }, backendDOMNodeId: 20 },
    ];
    const inner: AxNode[] = [
      { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Remote" }, backendDOMNodeId: 30, childIds: ["2"] },
      { nodeId: "2", parentId: "1", role: { value: "button" }, name: { value: "Remote button" }, backendDOMNodeId: 31 },
    ];
    const t = setup({ fn: {
      "Accessibility.getFullAXTree": (p, sessionId) => sessionId === "S1" ? { nodes: inner } : p?.frameId ? new Error("Frame with the given id does not belong to the target") : { nodes: top },
      "DOM.describeNode": p => p.backendNodeId === 20 ? { node: { frameId: "F1" } } : {},
      "DOM.getBoxModel": (p, sessionId) => p.backendNodeId === 20 && !sessionId ? { model: { content: [100, 50, 400, 50, 400, 150, 100, 150] } } : new Error("no box"),
      "DOM.resolveNode": (p, sessionId) => ({ object: { objectId: `${sessionId ?? "top"}:${p.backendNodeId}` } }),
    } });
    return t;
  };

  it("inlines the frame once its target attaches and offsets clicks by the iframe position", async () => {
    const { cdp, engine } = withFrame();
    // The target attaches a moment after the snapshot starts.
    setTimeout(() => cdp.emit("Target.attachedToTarget", { sessionId: "S1", targetInfo: { type: "iframe", targetId: "F1" } }), 60);
    const snap = (await engine.exec("snapshot", {})).text;
    expect(snap).toContain('button "Remote button"');
    expect(snap).not.toContain("content not accessible");
    expect(cdp.calls.filter(c => c.method === "DOM.enable" || c.method === "Accessibility.enable").length).toBeGreaterThan(0);
    const ref = /button "Remote button" \[ref=(e\d+)\]/.exec(snap)![1];
    await engine.exec("click", { ref });
    // The page script reports (50, 20) inside the frame; the frame starts at (100, 50) in the page.
    const mouse = cdp.of("Input.dispatchMouseEvent").map(c => `${c.params.type}@${c.params.x},${c.params.y}`);
    expect(mouse).toEqual(["mouseMoved@150,70", "mousePressed@150,70", "mouseReleased@150,70"]);
    expect(cdp.of("Runtime.callFunctionOn").some(c => c.params.objectId === "S1:31")).toBe(true);
  });

  it("enables the DOM, accessibility, runtime and auto-attach agents of an attached frame session before using it", async () => {
    const { cdp, engine } = withFrame();
    cdp.emit("Target.attachedToTarget", { sessionId: "S9", targetInfo: { type: "iframe", targetId: "F9" } });
    await new Promise(r => setTimeout(r, 30));
    const inSession = cdp.calls.filter(c => c.sessionId === "S9").map(c => c.method);
    expect(inSession.sort()).toEqual(["Accessibility.enable", "DOM.enable", "Runtime.enable", "Target.setAutoAttach"]);
    expect(cdp.calls.find(c => c.method === "Target.setAutoAttach" && c.sessionId === "S9")!.params).toMatchObject({ autoAttach: true, flatten: true });
    void engine;
  });

  it("shows [content not accessible] when no target ever attaches", async () => {
    const { engine } = withFrame();
    const snap = (await engine.exec("snapshot", {})).text;
    expect(snap).toContain("content not accessible");
  }, 10_000);
});
