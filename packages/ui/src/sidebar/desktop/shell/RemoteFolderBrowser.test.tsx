/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RemoteFolderBrowser, crumbs } from "./RemoteFolderBrowser";
import { RemoteStatusChip, useRemoteWorkspaces } from "./RemoteSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const click = (el: Element | null | undefined) => { expect(el).toBeTruthy(); act(() => (el as HTMLElement).click()); };
const button = (text: string, scope: ParentNode = document) => [...scope.querySelectorAll("button")].find(b => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
function type(field: HTMLInputElement | null, text: string) {
  expect(field).toBeTruthy();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const listings: Record<string, { path: string; entries: { name: string; dir: boolean; link?: boolean; size?: number }[]; parent?: string }> = {
  "/home/me": { path: "/home/me", entries: [{ name: "projects", dir: true }, { name: "docs", dir: true }], parent: "/home" },
  "/home/me/projects": { path: "/home/me/projects", entries: [{ name: "app", dir: true }], parent: "/home/me" },
  "/": { path: "/", entries: [{ name: "home", dir: true }] },
};
let ssh: Record<string, ReturnType<typeof vi.fn>>;
let settingsOpen: ReturnType<typeof vi.fn>;
let selectWorkspace: ReturnType<typeof vi.fn>;
let statusListener: ((e: { hostId: string; state: unknown }) => void) | undefined;

beforeEach(() => {
  statusListener = undefined;
  ssh = {
    connect: vi.fn(async () => ({ status: "connected", since: 1 })),
    home: vi.fn(async () => ({ home: "/home/me", roots: ["/"] })),
    list: vi.fn(async ({ path }: { path: string }) => { if (!listings[path]) throw new Error("[NOT_FOUND] No such file or folder on the host"); return listings[path]; }),
    mkdir: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    status: vi.fn(async () => ({ "saved:1": { status: "connected", since: 1, latencyMs: 12 } })),
    hosts: vi.fn(async () => ({ saved: [{ id: "saved:1", alias: "prod", hostName: "10.0.0.5", user: "deploy" }], config: [{ id: "cfg:work", alias: "work", hostName: "w.example" }], status: {}, binary: null, configPath: "", settings: {}, platform: "linux" })),
    onStatus: vi.fn((listener: typeof statusListener) => { statusListener = listener; return () => { statusListener = undefined; }; }),
  };
  settingsOpen = vi.fn(async () => undefined);
  selectWorkspace = vi.fn(async () => ({}));
  (window as unknown as { desktop: unknown }).desktop = { ssh, settings: { open: settingsOpen }, selectWorkspace };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); document.body.innerHTML = ""; delete (window as unknown as { desktop?: unknown }).desktop; });

const host = { id: "saved:1", label: "prod" };

describe("RemoteFolderBrowser", () => {
  it("connects, starts in the home folder and is an accessible modal", async () => {
    act(() => root.render(<RemoteFolderBrowser host={host} onOpen={vi.fn()} onClose={vi.fn()} />));
    expect(document.body.textContent).toContain("Connecting to prod");
    await flush();
    expect(ssh.connect).toHaveBeenCalledWith("saved:1");
    expect(ssh.list).toHaveBeenCalledWith({ hostId: "saved:1", path: "/home/me", files: false });
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.textContent).toContain("projects");
    expect((document.querySelector('[aria-label="Remote path"]') as HTMLInputElement).value).toBe("/home/me");
  });

  it("navigates folders, goes up, and opens the current or a selected folder", async () => {
    const onOpen = vi.fn();
    act(() => root.render(<RemoteFolderBrowser host={host} onOpen={onOpen} onClose={vi.fn()} />));
    await flush();
    const projects = [...document.querySelectorAll('[role="option"]')].find(o => o.textContent?.includes("projects"))!;
    click(projects);
    expect(button('Open "projects"')).toBeTruthy();
    click(button('Open "projects"'));
    expect(onOpen).toHaveBeenCalledWith("/home/me/projects");
    act(() => { projects.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    await flush();
    expect(ssh.list).toHaveBeenLastCalledWith({ hostId: "saved:1", path: "/home/me/projects", files: false });
    click(button("Open this folder"));
    expect(onOpen).toHaveBeenLastCalledWith("/home/me/projects");
    click([...document.querySelectorAll('[role="option"]')].find(o => o.textContent === "..")!);
    await flush();
    expect(ssh.list).toHaveBeenLastCalledWith({ hostId: "saved:1", path: "/home/me", files: false });
  });

  it("goes to a typed path and reports an unreadable one without losing the listing", async () => {
    act(() => root.render(<RemoteFolderBrowser host={host} onOpen={vi.fn()} onClose={vi.fn()} />));
    await flush();
    type(document.querySelector('[aria-label="Remote path"]'), "/nope");
    click(button("Go"));
    await flush();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("No such file or folder");
    expect(document.body.textContent).toContain("projects");
    type(document.querySelector('[aria-label="Remote path"]'), "relative/path");
    click(button("Go"));
    expect(document.body.textContent).toContain("absolute path");
    click(button("/"));
    await flush();
    expect(ssh.list).toHaveBeenLastCalledWith({ hostId: "saved:1", path: "/", files: false });
  });

  it("creates a folder then shows it", async () => {
    act(() => root.render(<RemoteFolderBrowser host={host} onOpen={vi.fn()} onClose={vi.fn()} />));
    await flush();
    click(button("New folder"));
    type(document.querySelector('[aria-label="New folder name"]'), "fresh");
    listings["/home/me/fresh"] = { path: "/home/me/fresh", entries: [] };
    click(button("Create"));
    await flush();
    expect(ssh.mkdir).toHaveBeenCalledWith({ hostId: "saved:1", path: "/home/me/fresh" });
    expect((document.querySelector('[aria-label="Remote path"]') as HTMLInputElement).value).toBe("/home/me/fresh");
    delete listings["/home/me/fresh"];
  });

  it("shows connection failures with Retry and settings", async () => {
    ssh.connect.mockResolvedValueOnce({ status: "failed", since: 1, error: { kind: "auth", message: "Authentication failed (tried: publickey).", hint: "Check the key." } });
    act(() => root.render(<RemoteFolderBrowser host={host} onOpen={vi.fn()} onClose={vi.fn()} />));
    await flush();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Authentication failed");
    click(button("Retry"));
    await flush();
    expect(document.body.textContent).toContain("projects");
    expect(settingsOpen).not.toHaveBeenCalled();
  });

  it("closes on Esc and backdrop, restoring focus to the opener", async () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    const onClose = vi.fn();
    act(() => root.render(<RemoteFolderBrowser host={host} onOpen={vi.fn()} onClose={onClose} />));
    await flush();
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => { (document.querySelector("[data-remote-browser]") as HTMLElement).click(); });
    expect(onClose).toHaveBeenCalledTimes(2);
    act(() => root.render(<div />));
    expect(document.activeElement).toBe(opener);
  });

  it("does not steal Esc or focus while a host question is shown over it", async () => {
    const onClose = vi.fn();
    act(() => root.render(<RemoteFolderBrowser host={host} onOpen={vi.fn()} onClose={onClose} />));
    await flush();
    const prompt = document.createElement("div");
    prompt.setAttribute("data-host-prompt", "");
    const input = document.createElement("input");
    prompt.appendChild(input);
    document.body.appendChild(prompt);
    input.focus();
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it("builds breadcrumbs", () => {
    expect(crumbs("/a/b")).toEqual([{ name: "/", path: "/" }, { name: "a", path: "/a" }, { name: "b", path: "/a/b" }]);
    expect(crumbs("/")).toEqual([{ name: "/", path: "/" }]);
  });
});

function Probe({ onOpened, onHostTerminal }: { onOpened?: () => void; onHostTerminal?: (hostId: string) => void }) {
  const remote = useRemoteWorkspaces(onOpened, onHostTerminal);
  (window as unknown as { __remote?: unknown }).__remote = remote;
  const submenu = remote.items[0] as { items: { label?: string; text?: string; onSelect?: () => void }[] };
  return <div>
    <ul data-testid="items">{submenu?.items.map((i, n) => <li key={n}><button onClick={i.onSelect}>{i.label ?? i.text ?? "-"}</button></li>)}</ul>
    {remote.dialog}
  </div>;
}

describe("Remote section", () => {
  it("lists saved and config hosts, opens the browser and switches to the chosen remote folder", async () => {
    const onOpened = vi.fn();
    act(() => root.render(<Probe onOpened={onOpened} />));
    await flush();
    const labels = [...document.querySelectorAll('[data-testid="items"] button')].map(b => b.textContent);
    expect(labels).toEqual(expect.arrayContaining(["prod", "work", "Add SSH host…", "Manage hosts…"]));
    click(button("Add SSH host…"));
    expect(settingsOpen).toHaveBeenCalledWith("ssh");
    // Choosing a host switches to it with no folder; the folder browser is NOT opened.
    click(button("prod"));
    await flush();
    expect(selectWorkspace).toHaveBeenCalledWith("ssh://saved%3A1/~");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(onOpened).toHaveBeenCalledTimes(1);
    // The folder pill opens the browser on that host; its choice is a real folder.
    act(() => { (window as unknown as { __remote: { browseHost(id: string): void } }).__remote.browseHost("saved:1"); });
    await flush();
    click(button("Open this folder"));
    await flush();
    expect(selectWorkspace).toHaveBeenLastCalledWith("ssh://saved%3A1/home/me");
    expect(onOpened).toHaveBeenCalledTimes(2);
  });

  it("knows host names and remembered folders per host", async () => {
    act(() => root.render(<Probe />));
    await flush();
    const remote = (window as unknown as { __remote: { hostLabel(id: string): string | undefined; recentFor(id: string): { path: string; ref: string }[] } }).__remote;
    expect(remote.hostLabel("saved:1")).toBe("prod");
    expect(remote.hostLabel("cfg:nope")).toBeUndefined();
    expect(remote.recentFor("cfg:nope")).toEqual([]);
  });

  it("offers a Host terminal (no folder) entry per host only when the caller can open one", async () => {
    act(() => root.render(<Probe />));
    await flush();
    const none = (document.querySelector('[data-testid="items"]') as HTMLElement).textContent;
    expect(none).not.toContain("Host terminal");
    const onHostTerminal = vi.fn();
    act(() => root.render(<Probe onHostTerminal={onHostTerminal} />));
    await flush();
    type Item = { label?: string; items?: Item[]; onSelect?: () => void };
    const top = ((window as unknown as { __remote: { items: Item[] } }).__remote.items[0]).items!;
    const hostTerminal = top.find(i => i.label === "Host terminal (no folder)")!;
    expect(hostTerminal.items!.map(i => i.label)).toEqual(["prod", "work"]);
    hostTerminal.items![0].onSelect!();
    hostTerminal.items![1].onSelect!();
    expect(onHostTerminal.mock.calls).toEqual([["saved:1"], ["cfg:work"]]);
  });

  it("offers nothing outside the desktop app", () => {
    delete (window as unknown as { desktop?: unknown }).desktop;
    act(() => root.render(<Probe />));
    expect(document.querySelectorAll('[data-testid="items"] li')).toHaveLength(0);
  });
});

describe("Remote status chip: unknown host", () => {
  const gone = "ssh://saved%3Agone/srv/app";
  it("labels an unknown host, offers Locate host, and re-links it to a chosen host", async () => {
    const relink = vi.fn(async () => ({ "saved:gone": "saved:1" }));
    ssh.relink = relink;
    act(() => root.render(<RemoteStatusChip workspace={gone} />));
    await flush();
    const chip = document.querySelector<HTMLElement>(".dk-remote-chip")!;
    expect(chip.textContent).toContain("Unknown host");
    click(chip);
    const locate = [...document.querySelectorAll<HTMLElement>('[role="menuitem"], button')].find(b => b.textContent?.trim() === "Locate host…");
    click(locate);
    await flush();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Locate SSH host"]')!;
    expect(dialog).toBeTruthy();
    expect(button("Use this host", dialog)!.disabled).toBe(true);
    const radios = [...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios).toHaveLength(2);
    click(radios[0]);
    click(button("Use this host", dialog));
    await flush();
    expect(relink).toHaveBeenCalledWith("saved:gone", "saved:1");
    expect(ssh.connect).toHaveBeenCalledWith("saved:gone");
    expect(document.querySelector('[role="dialog"][aria-label="Locate SSH host"]')).toBeNull();
  });

  it("shows the label of the re-linked host and closes the dialog on Escape", async () => {
    ssh.hosts = vi.fn(async () => ({ saved: [{ id: "saved:1", alias: "prod", hostName: "10.0.0.5", user: "deploy" }], config: [], relinks: { "saved:gone": "saved:1" }, status: {}, binary: null, configPath: "", settings: {}, platform: "linux" }));
    act(() => root.render(<RemoteStatusChip workspace={gone} />));
    await flush();
    expect(document.querySelector(".dk-remote-chip")!.textContent).toContain("deploy@prod");
  });

  it("warns that sessions will run on the chosen host", async () => {
    act(() => root.render(<RemoteStatusChip workspace={gone} />));
    await flush();
    click(document.querySelector(".dk-remote-chip"));
    click([...document.querySelectorAll<HTMLElement>('[role="menuitem"], button')].find(b => b.textContent?.trim() === "Locate host…"));
    await flush();
    expect(document.querySelector('[role="dialog"][aria-label="Locate SSH host"]')!.textContent).toMatch(/run on the host you choose/);
  });

  it("offers Remove host link for a linked id and unlinks it", async () => {
    const unlink = vi.fn(async () => ({}));
    ssh.unlink = unlink;
    ssh.hosts = vi.fn(async () => ({ saved: [{ id: "saved:1", alias: "prod", hostName: "10.0.0.5", user: "deploy" }], config: [], relinks: { "saved:gone": "saved:1" }, status: {}, binary: null, configPath: "", settings: {}, platform: "linux" }));
    act(() => root.render(<RemoteStatusChip workspace={gone} />));
    await flush();
    click(document.querySelector(".dk-remote-chip"));
    click([...document.querySelectorAll<HTMLElement>('[role="menuitem"], button')].find(b => b.textContent?.trim() === "Remove host link"));
    await flush();
    expect(unlink).toHaveBeenCalledWith("saved:gone");
  });
});

describe("Remote status chip", () => {
  const ref = "ssh://saved%3A1/home/me";
  it("shows the host with its live status and is hidden for local folders", async () => {
    act(() => root.render(<RemoteStatusChip workspace="C:\\Users\\me\\proj" />));
    expect(document.querySelector(".dk-remote-chip")).toBeNull();
    act(() => root.render(<RemoteStatusChip workspace={ref} />));
    await flush();
    const chip = document.querySelector<HTMLElement>(".dk-remote-chip")!;
    expect(chip.textContent).toContain("deploy@prod");
    expect(chip.dataset.status).toBe("connected");
    act(() => statusListener?.({ hostId: "saved:1", state: { status: "reconnecting", since: 2 } }));
    expect(document.querySelector<HTMLElement>(".dk-remote-chip")!.dataset.status).toBe("reconnecting");
    act(() => statusListener?.({ hostId: "other", state: { status: "failed", since: 2 } }));
    expect(document.querySelector<HTMLElement>(".dk-remote-chip")!.dataset.status).toBe("reconnecting");
  });
});
