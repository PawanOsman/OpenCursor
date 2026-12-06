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
import { DEFAULT_COMPUTER_USE, type ComputerHostStatus, type ComputerUseConfig } from "@opencursor/core/agent/computer/types";
import {
  COMPUTER_APPROVAL_MODES, COMPUTER_FIXED_POLICIES, COMPUTER_NUMBER_SPECS, COMPUTER_PERMISSION_SPECS, COMPUTER_SECTIONS, COMPUTER_TOGGLE_SPECS,
  FULL_ACCESS_BYPASSES, FULL_ACCESS_KEEPS, FULL_ACCESS_WARNING,
} from "@opencursor/core/agent/computer/catalog";
import { normalizeComputerUse } from "@opencursor/core/agent/computer/settings";
import { ComputerPanel } from "./ComputerPanel";
import { EMPTY_FEATURES, type FeatureConfig } from "../features";
import { vscode } from "../../shared/vscode";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));

let root: Root;
let container: HTMLDivElement;
const saved = vi.fn();
/** Lets a test play the host: it re-sends the (normalised) configuration after a save. */
let hostSends: (config: ComputerUseConfig) => void = () => undefined;

function Harness({ initial }: { initial?: Partial<ComputerUseConfig> }) {
  const [features, setFeatures] = React.useState<FeatureConfig>({ ...EMPTY_FEATURES, computerUse: { ...DEFAULT_COMPUTER_USE, enabled: true, ...initial } });
  hostSends = (config) => setFeatures((current) => ({ ...current, computerUse: config }));
  return <ComputerPanel features={features} setFeatures={(patch) => { saved(patch); setFeatures((current) => ({ ...current, ...patch })); }} />;
}

function render(initial?: Partial<ComputerUseConfig>) { act(() => root.render(<Harness initial={initial} />)); }
function receive(data: unknown) { act(() => window.dispatchEvent(new MessageEvent("message", { data }))); }
function posted(type: string): any[] { return vi.mocked(vscode.postMessage).mock.calls.map(([message]) => message as any).filter((message) => message.type === type); }
function lastSaved(): ComputerUseConfig { return saved.mock.calls[saved.mock.calls.length - 1][0].computerUse; }
const click = (element: Element | null | undefined) => { expect(element).toBeTruthy(); act(() => (element as HTMLElement).click()); };
const byLabel = <T extends Element = HTMLElement>(label: string) => container.querySelector<T>(`[aria-label="${label}"]`);
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);
const auditButton = (text: string) => [...container.querySelectorAll(".computer-audit button")].find((item) => item.textContent?.trim() === text);
function type(field: HTMLInputElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function commit(field: HTMLInputElement) { act(() => { field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); }); }
function press(field: Element, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => { field.dispatchEvent(event); });
  return event;
}
function addTo(label: string, text: string) {
  type(byLabel<HTMLInputElement>(`Add to ${label}`)!, text);
  click(byLabel(`Add to ${label}`)!.parentElement!.querySelector("button"));
}
const readyStatus: ComputerHostStatus = {
  available: true, platform: "win32", driver: { name: "SendInput helper", ready: true }, capture: { ready: true },
  permissions: { screen: "n/a", accessibility: "n/a" }, elevated: false, displays: 2, shortcutRegistered: false, running: false, hints: [],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("loading and layout", () => {
  it("asks the host for status, displays and the audit log on mount, and shows the risk notice", () => {
    render();
    expect(posted("computerStatus")).toHaveLength(1);
    expect(posted("computerDisplays")).toHaveLength(1);
    expect(posted("computerAuditGet")[0].limit).toBeGreaterThan(0);
    expect(container.querySelector('[role="note"]')?.textContent).toMatch(/real desktop/);
    expect(container.querySelector("h1")?.textContent).toBe("Computer use");
  });

  it("refreshes the status on an interval and stops after unmount", () => {
    render();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(posted("computerStatus")).toHaveLength(2);
    act(() => root.unmount());
    vi.mocked(vscode.postMessage).mockClear();
    act(() => { vi.advanceTimersByTime(15000); });
    expect(posted("computerStatus")).toHaveLength(0);
    root = createRoot(container);
  });

  it("dims and disables every control while the master switch is off, but keeps status, test and audit usable", () => {
    render({ enabled: false });
    expect(byLabel("Approval mode")?.hasAttribute("disabled")).toBe(true);
    expect(byLabel<HTMLInputElement>("Screenshot size")?.disabled).toBe(true);
    expect(byLabel<HTMLInputElement>("Add to Allowed apps")?.disabled).toBe(true);
    expect(container.querySelector('[role="group"][aria-label="Apps & windows"]')?.getAttribute("aria-disabled")).toBe("true");
    expect(byLabel<HTMLInputElement>("Enable computer use")?.disabled).toBeFalsy();
    expect(button("Run test")?.hasAttribute("disabled")).toBe(false);
    expect(auditButton("Refresh")?.hasAttribute("disabled")).toBe(false);
  });

  it("uses native switches and labelled number fields so the page is keyboard accessible", () => {
    render();
    expect(container.querySelectorAll('input[role="switch"]').length).toBeGreaterThanOrEqual(8);
    for (const field of container.querySelectorAll<HTMLInputElement>('input[type="number"]')) expect(field.getAttribute("aria-label")).toBeTruthy();
  });
});

describe("whole-object writes", () => {
  it("saves the entire computerUse object with the master switch change", () => {
    render({ enabled: false });
    click(byLabel("Enable computer use"));
    expect(lastSaved()).toEqual({ ...DEFAULT_COMPUTER_USE, permissions: { ...DEFAULT_COMPUTER_USE.permissions }, enabled: true });
    expect(Object.keys(lastSaved()).sort()).toEqual(Object.keys(DEFAULT_COMPUTER_USE).sort());
  });

  it.each([
    ["Allow controlling OpenCursor itself", "allowSelf"],
    ["Allow terminals and command surfaces", "allowTerminals"],
    ["Show the on-screen indicator", "showIndicator"],
    ["Record typed text in the audit log", "logTypedText"],
  ] as const)("toggles %s", (label, key) => {
    render();
    click(byLabel(label));
    expect(lastSaved()[key]).toBe(!DEFAULT_COMPUTER_USE[key]);
    expect(lastSaved().enabled).toBe(true);
    expect(Object.keys(lastSaved())).toHaveLength(Object.keys(DEFAULT_COMPUTER_USE).length);
  });

  it("writes the approval mode and explains the selected one", () => {
    render();
    expect(container.textContent).toMatch(/needs your approval in the chat/);
    click(byLabel("Approval mode"));
    click([...document.querySelectorAll('[role="option"]')].find((item) => item.textContent === "Ask for new apps"));
    expect(lastSaved().approval).toBe("new-apps");
    expect(container.textContent).toMatch(/asks once before touching an app/);
  });

  it("clamps numeric fields on commit and only writes real changes", () => {
    render();
    const edge = byLabel<HTMLInputElement>("Screenshot size")!;
    type(edge, "99999");
    commit(edge);
    expect(lastSaved().maxEdge).toBe(2560);
    expect(edge.value).toBe("2560");
    saved.mockClear();
    type(edge, "2560");
    commit(edge);
    expect(saved).not.toHaveBeenCalled();
    const delay = byLabel<HTMLInputElement>("Pause after each action")!;
    type(delay, "99999");
    commit(delay);
    expect(lastSaved().stepDelayMs).toBe(5000);
    type(delay, "-20");
    commit(delay);
    expect(lastSaved().stepDelayMs).toBe(0);
    saved.mockClear();
    const minute = byLabel<HTMLInputElement>("Actions per minute")!;
    type(minute, "");
    commit(minute);
    expect(saved).not.toHaveBeenCalled();
    expect(minute.value).toBe(String(DEFAULT_COMPUTER_USE.maxActionsPerMinute));
  });

  it("commits a number with Enter", () => {
    render();
    const quality = byLabel<HTMLInputElement>("Screenshot quality")!;
    type(quality, "12");
    press(quality, "Enter");
    expect(lastSaved().quality).toBe(30);
  });

  it("writes the pace and limit fields", () => {
    render();
    for (const [label, key, value] of [["Actions per run", "maxActionsPerRun", "250"], ["Actions per minute", "maxActionsPerMinute", "30"], ["Pause after each action", "stepDelayMs", "1000"]] as const) {
      const field = byLabel<HTMLInputElement>(label)!;
      type(field, value);
      commit(field);
      expect(lastSaved()[key]).toBe(Number(value));
    }
  });

  it("an emptied number field goes back to its previous value instead of the minimum", () => {
    render();
    const field = byLabel<HTMLInputElement>("Actions per run")!;
    const before = field.value;
    type(field, "");
    commit(field);
    expect(saved).not.toHaveBeenCalled();
    expect(byLabel<HTMLInputElement>("Actions per run")!.value).toBe(before);
  });
});

describe("app list editors", () => {
  it("adds comma separated entries, ignores duplicates and removes chips", () => {
    render();
    const input = byLabel<HTMLInputElement>("Add to Allowed apps")!;
    type(input, "notepad.exe, title:*Invoice*");
    press(input, "Enter");
    expect(lastSaved().allowedApps).toEqual(["notepad.exe", "title:*Invoice*"]);
    expect(input.value).toBe("");
    addTo("Allowed apps", "NOTEPAD.EXE");
    expect(lastSaved().allowedApps).toEqual(["notepad.exe", "title:*Invoice*"]);
    click(byLabel("Remove notepad.exe from Allowed apps"));
    expect(lastSaved().allowedApps).toEqual(["title:*Invoice*"]);
  });

  it("edits the denied list independently", () => {
    render();
    addTo("Denied apps", "spotify");
    expect(lastSaved().deniedApps).toEqual(["spotify"]);
    expect(lastSaved().allowedApps).toEqual([]);
  });

  it("restores the default blocked apps", () => {
    render({ blockedApps: ["keepass"] });
    click(byLabel("Remove keepass from Protected sensitive apps"));
    expect(lastSaved().blockedApps).toEqual([]);
    click(button("Restore defaults"));
    expect(lastSaved().blockedApps).toEqual([...DEFAULT_COMPUTER_USE.blockedApps]);
  });

  it("disables Restore defaults while the defaults are in place", () => {
    render();
    expect(button("Restore defaults")?.hasAttribute("disabled")).toBe(true);
  });
});

describe("status, test and displays", () => {
  it("renders the host status with hints and shows Stop while a run is active", () => {
    render();
    expect(container.textContent).toMatch(/Checking this computer/);
    receive({ type: "computerStatus", status: { ...readyStatus, elevated: true, running: true } });
    expect(container.textContent).toContain("SendInput helper");
    expect(container.textContent).toMatch(/running as administrator/);
    click(button("Stop now"));
    expect(posted("computerEmergencyStop")).toHaveLength(1);
  });

  it("reports an unavailable host with its reason", () => {
    render();
    receive({ type: "computerStatus", status: { available: false, reason: "Computer use is available in OpenCursor Desktop only." } });
    expect(container.querySelector(".computer-status")?.textContent).toMatch(/Desktop only/);
  });

  it("runs the test, shows the preview and results, and ignores stale replies", () => {
    render();
    click(button("Run test"));
    const request = posted("computerTest")[0];
    expect(request.requestId).toEqual(expect.any(String));
    expect(container.textContent).toMatch(/Testing/);
    receive({ type: "computerTestResult", requestId: "someone-else", result: { ok: true } });
    expect(container.querySelector(".computer-preview")).toBeNull();
    receive({
      type: "computerTestResult", requestId: request.requestId,
      result: { ok: true, status: readyStatus, capture: { ok: true, ms: 41, width: 1920, height: 1080 }, preview: "data:image/jpeg;base64,AAAA", input: { ok: true, ms: 3 }, hints: ["Looks good."] },
    });
    expect(container.textContent).toMatch(/1920 x 1080 in 41 ms/);
    expect(container.textContent).toMatch(/Looks good\./);
    expect(container.querySelector<HTMLImageElement>(".computer-preview")?.src).toContain("data:image/jpeg");
    expect(posted("computerEmergencyStop")).toHaveLength(0);
  });

  it("refuses a preview that is not an inline image", () => {
    render();
    click(button("Run test"));
    receive({ type: "computerTestResult", requestId: posted("computerTest")[0].requestId, result: { ok: false, status: readyStatus, preview: "https://evil.example/x.png", input: { ok: false, ms: 0, error: "driver down" }, hints: [] } });
    expect(container.querySelector(".computer-preview")).toBeNull();
    expect(container.textContent).toMatch(/driver down/);
  });

  it("shows an inline error when the test fails or never answers", () => {
    render();
    click(button("Run test"));
    receive({ type: "computerTestResult", requestId: posted("computerTest")[0].requestId, error: "Screen Recording permission missing" });
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/Screen Recording/);
    click(button("Run test"));
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/timed out/);
  });

  const mainDisplay = { id: "7", index: 1, name: "Main", primary: true, bounds: { x: 0, y: 0, width: 2880, height: 1800 }, scaleFactor: 2 };
  const sideDisplay = { id: "8", index: 2, name: "Side", primary: false, bounds: { x: 2880, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };

  it("lists the detected displays with resolution, scale and position, and keeps an unavailable saved display", () => {
    render({ displayScope: "custom", displays: ["gone", "7"], display: "gone" });
    receive({ type: "computerDisplays", displays: [mainDisplay, sideDisplay] });
    const list = document.querySelector(".computer-display-list")!;
    expect(list.textContent).toContain("2880 x 1800 @ 200% at (0, 0)");
    expect(list.textContent).toContain("1920 x 1080 @ 100% at (2880, 0)");
    expect(list.textContent).toContain("primary");
    expect(list.textContent).toContain("Unavailable display (gone)");
    expect((byLabel<HTMLInputElement>("Display 1 Main"))!.checked).toBe(true);
    expect((byLabel<HTMLInputElement>("Display 2 Side"))!.checked).toBe(false);
  });

  it("offers Primary / All / Custom scopes and writes displayScope and the custom selection", () => {
    render();
    receive({ type: "computerDisplays", displays: [mainDisplay, sideDisplay] });
    expect(document.querySelector(".computer-displays .computer-note")!.textContent).toBe("The agent will see 1 display (1).");
    click(byLabel("Displays the agent sees"));
    click([...document.querySelectorAll('[role="option"]')].find((item) => item.textContent === "All displays"));
    expect(lastSaved()).toMatchObject({ displayScope: "all", display: "" });
    click(byLabel("Displays the agent sees"));
    click([...document.querySelectorAll('[role="option"]')].find((item) => item.textContent === "Custom"));
    // starts from the primary display so the selection is never empty
    expect(lastSaved()).toMatchObject({ displayScope: "custom", displays: ["7"], display: "7" });
    click(byLabel("Display 2 Side"));
    expect(lastSaved()).toMatchObject({ displayScope: "custom", displays: ["7", "8"] });
    expect(document.querySelector(".computer-displays .computer-note")!.textContent).toBe("The agent will see 2 displays (1, 2) as one image; black areas are outside the shared displays.");
  });

  it("the last checked display cannot be unchecked, and Identify asks the host", () => {
    render({ displayScope: "custom", displays: ["7"], display: "7" });
    receive({ type: "computerDisplays", displays: [mainDisplay, sideDisplay] });
    expect(byLabel<HTMLInputElement>("Display 1 Main")!.disabled).toBe(true);
    click([...document.querySelectorAll(".computer-display button")].find((item) => item.textContent === "Identify")!.closest("li")!.querySelectorAll("button")[0]);
    expect(posted("computerIdentify")[0]).toMatchObject({ type: "computerIdentify", id: "7" });
  });

  it("follows live display changes pushed by the host", () => {
    render();
    receive({ type: "computerDisplays", displays: [mainDisplay] });
    expect(document.querySelectorAll(".computer-display")).toHaveLength(1);
    receive({ type: "computerDisplays", displays: [mainDisplay, sideDisplay] });
    expect(document.querySelectorAll(".computer-display")).toHaveLength(2);
  });
});

describe("screenshot folder", () => {
  it("keeps Save screenshots unavailable without a folder", () => {
    render();
    expect(byLabel<HTMLInputElement>("Save screenshots to a folder")?.disabled).toBe(true);
  });

  it("browses through the host, writes the path, and clearing turns saving off", () => {
    render();
    click(button("Browse..."));
    const request = posted("computerPickFolder")[0];
    receive({ type: "computerFolder", requestId: "stale", path: "C:\\nope" });
    expect(saved).not.toHaveBeenCalled();
    receive({ type: "computerFolder", requestId: request.requestId, path: "C:\\Shots" });
    expect(lastSaved().screenshotFolder).toBe("C:\\Shots");
    expect(container.textContent).toContain("C:\\Shots");
    click(byLabel("Save screenshots to a folder"));
    expect(lastSaved().saveScreenshots).toBe(true);
    click(button("Clear"));
    expect(lastSaved()).toMatchObject({ screenshotFolder: "", saveScreenshots: false });
  });

  it("does nothing when the folder chooser is cancelled", () => {
    render();
    click(button("Browse..."));
    receive({ type: "computerFolder", requestId: posted("computerPickFolder")[0].requestId });
    expect(saved).not.toHaveBeenCalled();
  });
});

describe("emergency shortcut", () => {
  const field = () => byLabel<HTMLInputElement>("Emergency stop shortcut")!;

  it("records a chord and writes it", () => {
    render();
    click(button("Record"));
    expect(field().value).toMatch(/Press the new shortcut/);
    press(field(), "Control", { code: "ControlLeft", ctrlKey: true });
    expect(saved).not.toHaveBeenCalled();
    press(field(), "k", { code: "KeyK", ctrlKey: true, altKey: true });
    expect(lastSaved().emergencyShortcut).toBe("Ctrl+Alt+K");
    expect(field().value).toBe("Ctrl+Alt+K");
  });

  it("cancels with a bare Escape and keeps the event away from the surrounding dialog", () => {
    render();
    click(button("Record"));
    const event = press(field(), "Escape");
    expect(event.defaultPrevented).toBe(true);
    expect(saved).not.toHaveBeenCalled();
    expect(field().value).toBe(DEFAULT_COMPUTER_USE.emergencyShortcut);
  });

  it("explains a chord that needs Ctrl or Alt", () => {
    render();
    click(button("Record"));
    press(field(), "q", { code: "KeyQ", shiftKey: true });
    expect(container.textContent).toMatch(/Ctrl or Alt/);
    expect(saved).not.toHaveBeenCalled();
  });

  it("tells the user when the host replaced a reserved chord with its fallback", () => {
    render();
    click(button("Record"));
    press(field(), "Delete", { code: "Delete", ctrlKey: true, altKey: true });
    expect(lastSaved().emergencyShortcut).toBe("Ctrl+Alt+Delete");
    act(() => hostSends(normalizeComputerUse(lastSaved())));
    expect(field().value).toBe(DEFAULT_COMPUTER_USE.emergencyShortcut);
    expect(container.textContent).toMatch(/Ctrl\+Alt\+Delete" cannot be used/);
  });

  it("resets to the default shortcut", () => {
    render({ emergencyShortcut: "Ctrl+Alt+K" });
    click(button("Reset"));
    expect(lastSaved().emergencyShortcut).toBe(DEFAULT_COMPUTER_USE.emergencyShortcut);
    expect(button("Reset")?.hasAttribute("disabled")).toBe(true);
  });
});

describe("audit log", () => {
  const entry = (over = {}) => ({ at: Date.now(), action: "left_click", summary: "left_click (412, 300)", app: "notepad.exe", title: "Untitled", result: "ok", durationMs: 12, ...over });

  it("shows an empty state, then the entries with result badges", () => {
    render();
    receive({ type: "computerAudit", entries: [] });
    expect(container.querySelector(".computer-audit")?.textContent).toMatch(/No computer actions/);
    receive({ type: "computerAudit", entries: [entry(), entry({ summary: "type [12 chars]", result: "denied", detail: "blocked app", app: "keepass", title: undefined })] });
    const rows = container.querySelectorAll(".computer-audit tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("left_click (412, 300)");
    expect(rows[0].textContent).toContain("notepad.exe - Untitled");
    expect(rows[1].querySelector(".computer-pill.denied")?.textContent).toBe("denied");
    expect(rows[1].textContent).toContain("blocked app");
  });

  it("refreshes on request", () => {
    render();
    vi.mocked(vscode.postMessage).mockClear();
    click(auditButton("Refresh"));
    expect(posted("computerAuditGet")).toHaveLength(1);
  });

  it("clears only after confirmation", () => {
    render();
    receive({ type: "computerAudit", entries: [entry()] });
    click(auditButton("Clear"));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(posted("computerAuditClear")).toHaveLength(0);
    click([...dialog.querySelectorAll("button")].find((item) => item.textContent === "Cancel"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(posted("computerAuditClear")).toHaveLength(0);
    click(auditButton("Clear"));
    click([...document.querySelectorAll('[role="dialog"] button')].find((item) => item.textContent === "Clear log"));
    expect(posted("computerAuditClear")).toHaveLength(1);
    expect(container.querySelector(".computer-audit")?.textContent).toMatch(/No computer actions/);
  });

  it("ignores malformed host data", () => {
    render();
    receive({ type: "computerAudit", entries: [null, 3, { at: "x" }] });
    expect(container.querySelectorAll(".computer-audit tbody tr")).toHaveLength(0);
    receive(null);
    receive({ type: 5 });
    receive({ type: "computerStatus", status: null });
    expect(container.querySelector("h1")?.textContent).toBe("Computer use");
  });
});

// ---------------------------------------------------------------- permissions and policies

const choose = (selectLabel: string, option: string) => {
  click(byLabel(selectLabel));
  click([...document.querySelectorAll('[role="option"]')].find((item) => item.textContent === option));
};
const FULL_LABEL = "Full access (bypass all restrictions)";

describe("catalogue coverage", () => {
  it("renders every section of the catalogue in order, each with its description", () => {
    render();
    const labels = [...container.querySelectorAll(".section-label")].map((item) => item.textContent);
    const wanted = COMPUTER_SECTIONS.map((section) => section.label);
    expect(labels.filter((label) => wanted.includes(label!))).toEqual(wanted);
    for (const section of COMPUTER_SECTIONS) {
      expect(container.querySelector(`[role="group"][aria-label="${section.label}"]`)).toBeTruthy();
      expect(container.textContent).toContain(section.description);
    }
  });

  it("has a permission select for every action, showing the default", () => {
    render();
    expect(COMPUTER_PERMISSION_SPECS).toHaveLength(24);
    for (const spec of COMPUTER_PERMISSION_SPECS) {
      const select = byLabel(`${spec.label} permission`);
      expect(select, spec.id).toBeTruthy();
      expect(select!.textContent, spec.id).toBe({ allow: "Allow", ask: "Ask", deny: "Deny" }[spec.default]);
    }
  });

  it.each(COMPUTER_PERMISSION_SPECS.map((spec) => [spec.id, spec.label] as const))("writes Deny, Ask and Allow for %s", (id, label) => {
    render();
    for (const [option, value] of [["Deny", "deny"], ["Ask", "ask"], ["Allow", "allow"]] as const) {
      if (DEFAULT_COMPUTER_USE.permissions[id] === value && !saved.mock.calls.length) continue; // choosing the current value is a no-op
      choose(`${label} permission`, option);
      expect(lastSaved().permissions[id]).toBe(value);
      expect(lastSaved().enabled).toBe(true);
    }
    expect(Object.keys(lastSaved().permissions).sort()).toEqual(Object.keys(DEFAULT_COMPUTER_USE.permissions).sort());
  });

  it("leaves other actions untouched when one changes", () => {
    render();
    choose("Type text permission", "Deny");
    expect(lastSaved().permissions).toEqual({ ...DEFAULT_COMPUTER_USE.permissions, type: "deny" });
  });

  it.each(COMPUTER_TOGGLE_SPECS.map((spec) => [spec.key, spec.label] as const))("toggles %s", (key, label) => {
    render({ screenshotFolder: "C:\\Shots" });
    click(byLabel(label));
    expect(lastSaved()[key]).toBe(!DEFAULT_COMPUTER_USE[key]);
  });

  it("shows the password-field guard as Windows-only and disables it on macOS and Linux", () => {
    render();
    receive({ type: "computerStatus", status: { ...readyStatus, platform: "win32" } });
    expect(byLabel<HTMLInputElement>("Block password fields")?.disabled).toBe(false);
    for (const platform of ["darwin", "linux"] as const) {
      receive({ type: "computerStatus", status: { ...readyStatus, platform } });
      const toggle = byLabel<HTMLInputElement>("Block password fields");
      expect(toggle?.disabled).toBe(true);
      expect(toggle?.checked).toBe(false);
      expect(container.querySelectorAll('[aria-label="Block password fields"]')).toHaveLength(1);
      expect(container.textContent).toMatch(/Windows only\. On macOS and Linux/);
      saved.mockClear();
      click(toggle);
      expect(saved).not.toHaveBeenCalled();
    }
    // other settings are still there
    expect(byLabel("Block system launchers")).toBeTruthy();
    // and the toggle comes back with a Windows status
    receive({ type: "computerStatus", status: { ...readyStatus, platform: "win32" } });
    expect(byLabel<HTMLInputElement>("Block password fields")?.disabled).toBe(false);
    expect(container.textContent).not.toMatch(/Windows only\. On macOS and Linux/);
  });

  it.each(COMPUTER_NUMBER_SPECS.map((spec) => [spec.key, spec.label, spec.min, spec.max] as const))("clamps and writes %s", (key, label, min, max) => {
    render();
    const field = byLabel<HTMLInputElement>(label)!;
    expect(field.min).toBe(String(min));
    expect(field.max).toBe(String(max));
    const current = () => (saved.mock.calls.length ? lastSaved()[key] : DEFAULT_COMPUTER_USE[key]);
    type(field, String(max + 99999));
    commit(field);
    expect(current()).toBe(max);
    expect(field.value).toBe(String(max));
    type(field, String(min - 99999));
    commit(field);
    expect(current()).toBe(min);
    expect(field.value).toBe(String(min));
  });

  it("edits the three app lists", () => {
    render();
    addTo("Allowed apps", "calc");
    expect(lastSaved().allowedApps).toEqual(["calc"]);
    addTo("Denied apps", "spotify");
    expect(lastSaved().deniedApps).toEqual(["spotify"]);
    addTo("Protected sensitive apps", "vault");
    expect(lastSaved().blockedApps).toEqual([...DEFAULT_COMPUTER_USE.blockedApps, "vault"]);
  });

  it("summarises the permissions and warns on weakened protections", () => {
    render();
    expect(container.querySelector(".computer-overview")?.textContent).toMatch(/20 allow.*0 ask.*4 deny/);
    choose("Take screenshots permission", "Ask");
    expect(container.querySelector(".computer-overview")?.textContent).toMatch(/19 allow.*1 ask.*4 deny/);
    expect(container.textContent).not.toMatch(/not recommended/);
    click(byLabel("Block password fields"));
    expect(container.textContent).toMatch(/not recommended/);
  });

  it("lists the always-on rules and marks them", () => {
    render();
    const text = container.querySelector('[role="group"][aria-label="Safety policies"]')!.textContent!;
    for (const policy of COMPUTER_FIXED_POLICIES) expect(text).toContain(policy.label);
    expect(text).toMatch(/always on/);
  });

  it("disables permission selects and the reset button while computer use is off", () => {
    render({ enabled: false });
    expect(byLabel("Type text permission")?.hasAttribute("disabled")).toBe(true);
    expect(button("Reset to defaults")?.hasAttribute("disabled")).toBe(true);
  });

  it("migrates safely: a partial stored object still renders defaults", () => {
    render({ permissions: { type: "deny" } as any });
    expect(byLabel("Type text permission")!.textContent).toBe("Deny");
    expect(byLabel("Read the clipboard permission")!.textContent).toBe("Deny");
    expect(byLabel("Left click permission")!.textContent).toBe("Allow");
  });
});

describe("reset to defaults", () => {
  const dialogButton = (text: string) => [...document.querySelectorAll('[role="dialog"] button')].find((item) => item.textContent === text);

  it("asks first, then restores policies but keeps the switch, display and folder", () => {
    render({ display: "7", screenshotFolder: "C:\\Shots", approval: "auto", allowedApps: ["calc"], maxTypeChars: 10, permissions: { ...DEFAULT_COMPUTER_USE.permissions, type: "deny" } });
    click(button("Reset to defaults"));
    expect(saved).not.toHaveBeenCalled();
    click(dialogButton("Cancel"));
    expect(saved).not.toHaveBeenCalled();
    click(button("Reset to defaults"));
    click(dialogButton("Reset"));
    expect(lastSaved()).toEqual({ ...DEFAULT_COMPUTER_USE, enabled: true, display: "7", screenshotFolder: "C:\\Shots" });
    expect(byLabel("Type text permission")!.textContent).toBe("Allow");
  });

  it("also leaves Full access", () => {
    render({ approval: "full", fullAccessAcknowledged: true });
    click(button("Reset to defaults"));
    click(dialogButton("Reset"));
    expect(lastSaved()).toMatchObject({ approval: "ask", fullAccessAcknowledged: false });
    expect(container.querySelector(".computer-full-banner")).toBeNull();
    expect(container.querySelector(".computer-full-bar")).toBeNull();
  });
});

describe("Full access", () => {
  const dialog = () => document.querySelector('[role="dialog"]');
  const dialogButton = (text: string) => [...document.querySelectorAll('[role="dialog"] button')].find((item) => item.textContent === text) as HTMLButtonElement | undefined;

  it("offers the option as the last approval mode", () => {
    render();
    click(byLabel("Approval mode"));
    expect([...document.querySelectorAll('[role="option"]')].map((item) => item.textContent)).toEqual(COMPUTER_APPROVAL_MODES.map((item) => item.label));
    expect(COMPUTER_APPROVAL_MODES[COMPUTER_APPROVAL_MODES.length - 1].label).toMatch(/Full access/);
  });

  it("opens a modal confirmation first and writes nothing until it is confirmed", () => {
    render();
    choose("Approval mode", FULL_LABEL);
    expect(saved).not.toHaveBeenCalled();
    expect(dialog()?.getAttribute("aria-modal")).toBe("true");
    const text = dialog()!.textContent!;
    expect(text).toContain(FULL_ACCESS_WARNING);
    for (const item of [...FULL_ACCESS_BYPASSES, ...FULL_ACCESS_KEEPS]) expect(text).toContain(item);
    expect(container.querySelector(".computer-full-banner")).toBeNull();
  });

  it("needs the acknowledgement checkbox, and Cancel keeps the old mode", () => {
    render({ approval: "auto" });
    choose("Approval mode", FULL_LABEL);
    expect(dialogButton("Turn on Full access")!.disabled).toBe(true);
    click(dialogButton("Cancel"));
    expect(dialog()).toBeNull();
    expect(saved).not.toHaveBeenCalled();
    expect(byLabel("Approval mode")!.textContent).toBe("Automatic");
  });

  it("closes without changes on Escape", () => {
    render();
    choose("Approval mode", FULL_LABEL);
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(dialog()).toBeNull();
    expect(saved).not.toHaveBeenCalled();
  });

  it("confirming writes the mode and the acknowledgement together, then shows the red banner", () => {
    render();
    choose("Approval mode", FULL_LABEL);
    click(document.querySelector('[aria-label="I understand and accept the risk"]'));
    expect(dialogButton("Turn on Full access")!.disabled).toBe(false);
    click(dialogButton("Turn on Full access"));
    expect(saved).toHaveBeenCalledTimes(1);
    expect(lastSaved()).toMatchObject({ approval: "full", fullAccessAcknowledged: true, enabled: true });
    expect(container.querySelector('.computer-full-bar[role="alert"]')!.textContent).toMatch(/Full access is active/);
    const banner = container.querySelector(".computer-full-banner")!;
    expect(banner.textContent).toMatch(/Technical limits/);
    for (const item of FULL_ACCESS_KEEPS) expect(banner.textContent).toContain(item);
  });

  it("dims what is bypassed and labels it, but keeps always-on rules", () => {
    render({ approval: "full", fullAccessAcknowledged: true });
    expect(container.querySelectorAll(".computer-bypassed").length).toBeGreaterThan(30);
    expect(container.querySelector(".computer-overview")?.textContent).toMatch(/ignored in Full access/);
    const find = (title: string) => [...container.querySelectorAll(".row")].find((row) => row.querySelector(".row-title")?.textContent?.startsWith(title))!;
    expect(find("Left click").textContent).toMatch(/Bypassed by Full access/);
    expect(find("Block password fields").textContent).toMatch(/Bypassed by Full access/);
    expect(find("Actions per run").textContent).toMatch(/Bypassed by Full access/);
    expect(find("Emergency stop shortcut").textContent).not.toMatch(/Bypassed/);
    expect(find("Container execution mode").textContent).not.toMatch(/Bypassed/);
    expect(find("Container execution mode").textContent).toMatch(/always on/);
    expect(find("Keep an audit log").textContent).not.toMatch(/Bypassed/);
  });

  it("the banner button, or any other mode, switches back without a dialog", () => {
    render({ approval: "full", fullAccessAcknowledged: true });
    click(button("Switch back"));
    expect(dialog()).toBeNull();
    expect(lastSaved()).toMatchObject({ approval: "ask", fullAccessAcknowledged: true });
    expect(container.querySelector(".computer-full-banner")).toBeNull();
  });

  it("does not ask again once acknowledged, unless re-confirmation is on", () => {
    render({ approval: "auto", fullAccessAcknowledged: true });
    choose("Approval mode", FULL_LABEL);
    expect(dialog()).toBeNull();
    expect(lastSaved()).toMatchObject({ approval: "full", fullAccessAcknowledged: true });

    saved.mockClear();
    act(() => root.unmount());
    root = createRoot(container);
    render({ approval: "auto", fullAccessAcknowledged: true, reconfirmFullAccess: true });
    choose("Approval mode", FULL_LABEL);
    expect(dialog()).not.toBeNull();
    expect(saved).not.toHaveBeenCalled();
  });

  it("with re-confirmation on, leaving Full access clears the acknowledgement", () => {
    render({ approval: "full", fullAccessAcknowledged: true, reconfirmFullAccess: true });
    choose("Approval mode", "Automatic");
    expect(lastSaved()).toMatchObject({ approval: "auto", fullAccessAcknowledged: false });
  });

  it("a stored but unacknowledged full mode shows no banner and the restricted mode", () => {
    render({ approval: "full", fullAccessAcknowledged: false });
    expect(container.querySelector(".computer-full-banner")).toBeNull();
    expect(byLabel("Approval mode")!.textContent).toBe("Ask for every action");
  });

  it("describes the mode that is selected", () => {
    render({ approval: "full", fullAccessAcknowledged: true });
    expect(container.textContent).toContain(COMPUTER_APPROVAL_MODES[COMPUTER_APPROVAL_MODES.length - 1].description);
  });
});

describe("audit log and Full access", () => {
  it("badges entries approved by Full access", () => {
    render();
    receive({ type: "computerAudit", entries: [
      { at: Date.now(), action: "key", summary: "key win+r", app: "explorer.exe", result: "ok", durationMs: 3, approval: "full" },
      { at: Date.now(), action: "key", summary: "key a", result: "ok", durationMs: 3, approval: "policy" },
    ] });
    const rows = container.querySelectorAll(".computer-audit tbody tr");
    expect(rows[0].querySelector(".computer-pill.bad")?.textContent).toBe("full access");
    expect(rows[1].textContent).not.toMatch(/full access/);
  });
});

describe("unlimited limits", () => {
  const unlimitable = COMPUTER_NUMBER_SPECS.filter((spec) => spec.unlimited);

  it("every unlimitable row has an Unlimited switch; limits that cannot be switched off do not", () => {
    render();
    for (const spec of unlimitable) expect(byLabel<HTMLInputElement>(`${spec.label} ${spec.unlimited!.label.toLowerCase()}`), spec.label).not.toBeNull();
    expect(unlimitable.map((spec) => spec.key)).toEqual(expect.arrayContaining(["maxActionsPerRun", "maxActionsPerMinute", "maxTypeChars", "maxClipboardChars", "maxScrollTicks", "maxWaitSeconds", "maxHoldSeconds", "inactivityTimeoutSec", "maxBatchActions", "maxEdge"]));
    expect(byLabel("Screenshot quality unlimited")).toBeNull();
    expect(byLabel("Pause after each action unlimited")).toBeNull();
  });

  it("switching a limit to Unlimited stores 0, disables the input and shows the pill; switching back restores the last value", () => {
    render({ maxActionsPerRun: 42 });
    const field = byLabel<HTMLInputElement>("Actions per run")!;
    expect(field.value).toBe("42");
    click(byLabel("Actions per run unlimited"));
    expect(lastSaved().maxActionsPerRun).toBe(0);
    expect(byLabel<HTMLInputElement>("Actions per run")!.disabled).toBe(true);
    expect(byLabel<HTMLInputElement>("Actions per run")!.value).toBe("");
    expect(container.textContent).toContain("unlimited");
    click(byLabel("Actions per run unlimited"));
    expect(lastSaved().maxActionsPerRun).toBe(42);
    expect(byLabel<HTMLInputElement>("Actions per run")!.value).toBe("42");
  });

  it("an Unlimited limit that was stored as 0 switches back to the default when no earlier value is known", () => {
    render({ maxTypeChars: 0 });
    expect(byLabel<HTMLInputElement>("Characters per type call unlimited")!.checked).toBe(true);
    click(byLabel("Characters per type call unlimited"));
    expect(lastSaved().maxTypeChars).toBe(DEFAULT_COMPUTER_USE.maxTypeChars);
  });

  it("typing 0 clamps to the minimum instead of becoming Unlimited", () => {
    render();
    const field = byLabel<HTMLInputElement>("Actions per run")!;
    type(field, "0");
    commit(field);
    expect(lastSaved().maxActionsPerRun).toBe(1);
  });

  it("screenshot size offers Native resolution and the inactivity timeout offers Never", () => {
    render({ maxEdge: 0, inactivityTimeoutSec: 0 });
    expect(byLabel<HTMLInputElement>("Screenshot size native")!.checked).toBe(true);
    expect(byLabel<HTMLInputElement>("Inactivity timeout never")!.checked).toBe(true);
  });
});

describe("capture choices", () => {
  it("writes the automatic screenshot mode and keeps the legacy boolean in step", () => {
    render();
    click(byLabel("Screenshot after input actions"));
    click([...document.querySelectorAll('[role="option"]')].find((item) => item.textContent === "Never"));
    expect(lastSaved()).toMatchObject({ autoScreenshot: "off", screenshotAfterAction: false });
    click(byLabel("Screenshot after input actions"));
    click([...document.querySelectorAll('[role="option"]')].find((item) => item.textContent === "Always"));
    expect(lastSaved()).toMatchObject({ autoScreenshot: "always", screenshotAfterAction: true });
  });
  it("writes the pointer motion", () => {
    render();
    click(byLabel("Pointer movement"));
    click([...document.querySelectorAll('[role="option"]')].find((item) => item.textContent === "Smooth"));
    expect(lastSaved().pointerMotion).toBe("smooth");
  });
});

describe("UAC unattended (fleet)", () => {
  it("renders the managed, read-only state with no dialog when the deployment provisions it", () => {
    render({ uacPrompts: "allow", uacUnattended: true });
    receive({ type: "computerStatus", status: { ...readyStatus, elevated: true } });
    expect(container.textContent).toMatch(/Managed by deployment \(unattended\)/);
    expect(container.textContent).toMatch(/Unattended \/ fleet/);
    // The managed selector does not require the confirmation dialog, so none can be open.
    expect(container.querySelector(".computer-uac-dialog")).toBeNull();
  });
  it("is not managed for an ordinary elevated machine", () => {
    render({ uacPrompts: "ask", uacAcknowledged: true });
    receive({ type: "computerStatus", status: { ...readyStatus, elevated: true } });
    expect(container.textContent).not.toMatch(/Managed by deployment/);
  });
});

describe("tabs", () => {
  const tabs = () => [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
  const openPanels = () => [...container.querySelectorAll<HTMLElement>('[role="tabpanel"]')].filter((panel) => !panel.hidden).map((panel) => panel.id);
  beforeEach(() => { try { window.sessionStorage.clear(); } catch { /* optional */ } });

  it("shows one panel at a time, keeps the others mounted, and ties each tab to its panel", () => {
    render();
    expect(tabs().map((tab) => tab.textContent)).toEqual(["Overview", "Actions", "Apps", "Screen", "Safety", "Limits", "Activity"]);
    expect(openPanels()).toEqual(["computer-panel-overview"]);
    for (const tab of tabs()) expect(container.querySelector(`#${tab.getAttribute("aria-controls")}`)?.getAttribute("aria-labelledby")).toBe(tab.id);
    click(tabs()[4]);
    expect(openPanels()).toEqual(["computer-panel-safety"]);
    expect(container.querySelector("#computer-panel-safety")!.textContent).toContain("UAC prompts");
    expect(container.querySelectorAll('[role="tabpanel"]').length).toBe(7);
  });

  it("refreshes the audit log when Activity is opened, and Edit on the overview opens Actions", () => {
    render();
    const before = posted("computerAuditGet").length;
    click(tabs()[6]);
    expect(posted("computerAuditGet").length).toBe(before + 1);
    click(button("Edit"));
    expect(openPanels()).toEqual(["computer-panel-actions"]);
  });

  it("sets a whole group of actions with one change", () => {
    render();
    choose("Set all Mouse actions", "Deny all");
    const mouse = COMPUTER_PERMISSION_SPECS.filter((spec) => spec.group === "Mouse");
    expect(mouse.length).toBeGreaterThan(1);
    for (const spec of mouse) expect(lastSaved().permissions[spec.id]).toBe("deny");
    const other = COMPUTER_PERMISSION_SPECS.find((spec) => spec.group !== "Mouse")!;
    expect(lastSaved().permissions[other.id]).toBe(DEFAULT_COMPUTER_USE.permissions[other.id]);
  });
});

describe("audit log filter", () => {
  const rows = () => container.querySelectorAll(".computer-audit tbody tr").length;
  const entries = [
    { at: 3, action: "left_click", summary: "click Save", app: "notepad.exe", result: "ok", durationMs: 1 },
    { at: 2, action: "type", summary: "type text", app: "keepass.exe", result: "denied", detail: "protected app", durationMs: 1 },
    { at: 1, action: "key", summary: "press Enter", app: "notepad.exe", result: "error", durationMs: 1 },
  ];

  it("narrows by result and by search text, and can show everything again", () => {
    render();
    receive({ type: "computerAudit", entries });
    expect(rows()).toBe(3);
    choose("Show results", "Denied and failed");
    expect(rows()).toBe(2);
    type(byLabel<HTMLInputElement>("Search the audit log")!, "KeePass protected");
    expect(rows()).toBe(1);
    type(byLabel<HTMLInputElement>("Search the audit log")!, "nothing like this");
    expect(rows()).toBe(0);
    click(button("Show everything"));
    expect(rows()).toBe(3);
  });

  it("shows why the log could not be read or cleared", () => {
    render();
    receive({ type: "computerAudit", entries, error: "The audit log could not be cleared: EPERM" });
    expect(container.querySelector('.computer-audit [role="alert"]')?.textContent).toContain("could not be cleared");
    expect(rows()).toBe(3);
    receive({ type: "computerAudit", entries });
    expect(container.querySelector('.computer-audit [role="alert"]')).toBeNull();
  });
});
