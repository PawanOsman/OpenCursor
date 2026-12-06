/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Settings > Computer use (OpenCursor Desktop only). Talks to the core SettingsPanel, which relays to the
// desktop ComputerHost: status, test, displays, audit log and the folder chooser. The configuration itself
// is ONE object (FeatureConfig.computerUse); every change sends the whole object, because the feature store
// replaces top-level keys.
import * as React from "react";
import { Select } from "../../shared/Select";
import { Icon } from "../../shared/icons";
import { vscode } from "../../shared/vscode";
import {
  COMPUTER_UAC_ALTERNATIVE,
  COMPUTER_UAC_HOW,
  COMPUTER_UAC_MODE_SPECS,
  COMPUTER_UAC_NOT_ELEVATED,
  COMPUTER_UAC_RISKS,
  COMPUTER_UAC_SUMMARY,
  FULL_ACCESS_BYPASSES,
  FULL_ACCESS_KEEPS,
  FULL_ACCESS_WARNING,
  type ComputerSectionId,
} from "@opencursor/core/agent/computer/catalog";
import {
  COMPUTER_LIMITS,
  DEFAULT_COMPUTER_USE,
  type ComputerAction,
  type ComputerPermission,
  type ComputerApprovalMode,
  type ComputerAuditEntry,
  type ComputerDisplayInfo,
  type ComputerHostStatus,
  type ComputerSettingsReply,
  type ComputerSettingsRequest,
  type ComputerTestResult,
  type ComputerUacCheckResult,
  type ComputerUacMode,
  type ComputerUseConfig,
} from "@opencursor/core/agent/computer/types";
import type { FeatureConfig } from "../features";
import { SettingsDialog } from "./SettingsDialog";
import { SettingsTabs, type SettingsTab } from "./SettingsTabs";
import { Toggle } from "./Toggle";
import { AppListEditor, ComputerRulesEditor, Group, NumberField, Row } from "../../shared/rules/ComputerRulesEditor";

// The row components moved to the shared rules editor; kept importable from here.
export { AppListEditor, NumberField };
import {
  APPROVAL_OPTIONS,
  acceleratorFromKey,
  addPatterns,
  auditApp,
  auditCounts,
  boundAudit,
  clampNumeric,
  formatAuditTime,
  filterAudit,
  fullAccessActive,
  isDefaultBlockedList,
  modeChange,
  needsFullAccessConfirm,
  numericRange,
  permissionCounts,
  permissionGroups,
  PERMISSION_OPTIONS,
  resetPolicies,
  resolvedConfig,
  safePreview,
  uacChange,
  uacNeedsConfirm,
  uacSelectable,
  statusHints,
  statusRows,
  type AuditFilter,
  type NumericKey,
} from "./computerModel";

const post = (message: ComputerSettingsRequest) => vscode.postMessage(message);
/** Every setting except the password-field guard: the editor shows exactly these on macOS and Linux, where that guard cannot work (see the note row in the safety section). */
const KEYS_WITHOUT_PASSWORD_GUARD: ReadonlySet<keyof ComputerUseConfig> = new Set((Object.keys(DEFAULT_COMPUTER_USE) as Array<keyof ComputerUseConfig>).filter((key) => key !== "blockPasswordFields"));
const STATUS_POLL_MS = 5000;

/** The page is one tab at a time. Every panel stays mounted (hidden), so a half-typed field survives a tab change. */
type ComputerTab = "overview" | "actions" | "apps" | "screen" | "safety" | "limits" | "activity";
const COMPUTER_TABS: readonly SettingsTab<ComputerTab>[] = [
  { id: "overview", label: "Overview" },
  { id: "actions", label: "Actions" },
  { id: "apps", label: "Apps" },
  { id: "screen", label: "Screen" },
  { id: "safety", label: "Safety" },
  { id: "limits", label: "Limits" },
  { id: "activity", label: "Activity" },
];
/** Catalogue sections shown on each tab (the rest of a tab is written out in the panel). */
const TAB_SECTIONS: Record<Exclude<ComputerTab, "overview">, readonly ComputerSectionId[]> = {
  actions: ["actions"], apps: ["apps", "clipboard"], screen: ["capture"], safety: ["safety"], limits: ["limits"], activity: ["logging"],
};
const TAB_KEY = "opencursor.settings.computerTab";
const savedTab = (): ComputerTab => {
  try {
    const value = window.sessionStorage?.getItem(TAB_KEY);
    return COMPUTER_TABS.some((tab) => tab.id === value) ? (value as ComputerTab) : "overview";
  } catch { return "overview"; }
};
const AUDIT_FILTERS: ReadonlyArray<{ id: AuditFilter; label: string }> = [
  { id: "all", label: "All results" },
  { id: "problems", label: "Denied and failed" },
  { id: "ok", label: "Succeeded" },
];
const TEST_TIMEOUT_MS = 30_000;

let requestCounter = 0;
const nextRequestId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++requestCounter}`;

function StatusCard({ status, onRefresh }: { status?: ComputerHostStatus | { available: false; reason: string }; onRefresh: () => void }) {
  const full = status && "platform" in status ? status : undefined;
  return (
    <div className="feature-card computer-status" role="region" aria-label="Status">
      <div className="fc-head">
        <div className="fc-title-input">Status</div>
        {full && <span className={"computer-pill " + (full.available ? "ok" : "bad")}>{full.available ? "Ready" : "Unavailable"}</span>}
        <button type="button" className="btn-ghost sm" onClick={onRefresh}>Refresh</button>
      </div>
      <div className="fc-body">
        {!status && <div className="fc-help" role="status"><span className="llama-spinner" /> Checking this computer...</div>}
        {status && !full && <div className="computer-note bad" role="status">{status.reason}</div>}
        {full && (
          <>
            <dl className="computer-facts">
              {statusRows(full).map((row) => (
                <div key={row.label} className="computer-fact">
                  <dt>{row.label}</dt>
                  <dd className={"tone-" + row.tone}>{row.value}</dd>
                </div>
              ))}
            </dl>
            {statusHints(full).map((hint) => <div key={hint} className="computer-note warn">{hint}</div>)}
            {full.running && (
              <div className="panel-actions" style={{ margin: 0 }}>
                <button type="button" className="btn-danger" onClick={() => post({ type: "computerEmergencyStop" })}>Stop now</button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

type TestState = { phase: "idle" } | { phase: "running"; requestId: string } | { phase: "done"; result: ComputerTestResult } | { phase: "error"; message: string };

function TestCard({ state, onTest }: { state: TestState; onTest: () => void }) {
  const running = state.phase === "running";
  const result = state.phase === "done" ? state.result : undefined;
  const preview = safePreview(result?.preview);
  return (
    <div className="feature-card computer-test" role="region" aria-label="Test">
      <div className="fc-head">
        <div className="fc-title-input">Test</div>
        <button type="button" className="btn-ghost sm" disabled={running} onClick={onTest}>
          {running ? <><span className="llama-spinner" /> Testing...</> : "Run test"}
        </button>
      </div>
      <div className="fc-body">
        <div className="fc-help">Takes a screenshot of the selected display and checks that the input driver is ready. It never clicks or types, and the preview is not saved.</div>
        {state.phase === "error" && <div className="computer-note bad" role="alert">{state.message}</div>}
        {result && (
          <div className="computer-test-result" role="status">
            <div className={"computer-note " + (result.ok ? "ok" : "bad")}>{result.ok ? "Computer use is ready." : "Computer use is not ready yet."}</div>
            <div className="computer-fact-line">
              <span>Screenshot</span>
              <b className={result.capture?.ok ? "tone-ok" : "tone-bad"}>
                {result.capture ? (result.capture.ok ? `${result.capture.width} x ${result.capture.height} in ${result.capture.ms} ms` : (result.capture.error || "Failed")) : "Not attempted"}
              </b>
            </div>
            <div className="computer-fact-line">
              <span>Input driver</span>
              <b className={result.input.ok ? "tone-ok" : "tone-bad"}>{result.input.ok ? `Ready (${result.input.ms} ms)` : (result.input.error || "Not ready")}</b>
            </div>
            {result.hints.map((hint) => <div key={hint} className="computer-note warn">{hint}</div>)}
            {preview && <img className="computer-preview" src={preview} alt="Preview of the captured screen" />}
          </div>
        )}
      </div>
    </div>
  );
}

function AuditLog({ entries, loaded, error, onRefresh, onClear }: { entries: ComputerAuditEntry[]; loaded: boolean; error?: string; onRefresh: () => void; onClear: () => void }) {
  const [filter, setFilter] = React.useState<AuditFilter>("all");
  const [query, setQuery] = React.useState("");
  const shown = filterAudit(entries, filter, query);
  const counts = auditCounts(entries);
  const narrowed = filter !== "all" || query.trim() !== "";
  return (
    <div className="feature-card computer-audit" role="region" aria-label="Audit log">
      <div className="fc-head">
        <div className="fc-title-input">Audit log</div>
        {entries.length > 0 && (
          <span className="computer-audit-counts">
            <span className="computer-pill ok">{counts.ok} ok</span>
            {counts.problems > 0 && <span className="computer-pill bad">{counts.problems} denied or failed</span>}
          </span>
        )}
        <button type="button" className="btn-ghost sm" onClick={onRefresh}>Refresh</button>
        <button type="button" className="btn-ghost sm" disabled={entries.length === 0} onClick={onClear}>Clear</button>
      </div>
      {error && <div className="computer-note bad" role="alert" style={{ margin: "0 16px 10px" }}>{error}</div>}
      {entries.length > 0 && (
        <div className="computer-audit-tools">
          <input type="search" aria-label="Search the audit log" placeholder="Search actions, apps and details" value={query} onChange={(event) => setQuery(event.target.value)} />
          <Select aria-label="Show results" value={filter} onChange={(event) => setFilter(event.target.value as AuditFilter)}>
            {AUDIT_FILTERS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </Select>
        </div>
      )}
      {entries.length === 0 ? (
        <div className="empty-card" style={{ border: 0, margin: 0 }}>{loaded ? "No computer actions have been recorded." : "Loading..."}</div>
      ) : shown.length === 0 ? (
        <div className="empty-card" style={{ border: 0, margin: 0 }} role="status">
          Nothing matches. <button type="button" className="btn-link" onClick={() => { setFilter("all"); setQuery(""); }}>Show everything</button>
        </div>
      ) : (
        <div className="cfg-table-scroll">
          <table className="cfg-table computer-audit-table" aria-label="Computer actions">
            <thead><tr><th className="c-time">Time</th><th>Action</th><th>App</th><th className="c-result">Result</th><th>Detail</th></tr></thead>
            <tbody>
              {shown.map((entry, index) => (
                <tr key={`${entry.at}-${index}`}>
                  <td className="c-time" title={new Date(entry.at).toLocaleString()}>{formatAuditTime(entry.at)}</td>
                  <td className="c-name" title={entry.summary}>{entry.summary}</td>
                  <td className="c-desc" title={auditApp(entry)}>{auditApp(entry) || <span className="c-empty">-</span>}</td>
                  <td className="c-result"><span className={"computer-pill " + entry.result}>{entry.result}</span>{entry.approval === "full" && <span className="computer-pill bad" title="Approved by Full access">full access</span>}{entry.action === "uac_respond" && <span className="computer-pill warn" title={entry.approval === "human" ? "A person decided" : entry.approval === "agent" ? "The agent answered Yes" : "UAC prompt"}>UAC{entry.approval === "human" ? " - you" : entry.approval === "agent" ? " - agent" : ""}</span>}</td>
                  <td className="c-desc" title={entry.detail}>{entry.detail || <span className="c-empty">-</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="fc-help" style={{ padding: "0 16px 14px" }}>
        {narrowed && entries.length > 0 ? `Showing ${shown.length} of ${entries.length}. ` : ""}Newest {COMPUTER_LIMITS.auditEntries} actions are kept on this device. Screenshots and clipboard text are never recorded.
      </div>
    </div>
  );
}

function ConfirmClear({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => void }) {
  return (
    <SettingsDialog title="Clear audit log" onClose={onClose} className="modal-sm">
      <div className="modal-body">
        <p className="confirm-text">Delete every recorded computer action? This cannot be undone.</p>
      </div>
      <div className="modal-foot">
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-danger" onClick={onConfirm}>Clear log</button>
      </div>
    </SettingsDialog>
  );
}

function FullAccessDialog({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => void }) {
  const [understood, setUnderstood] = React.useState(false);
  return (
    <SettingsDialog title="Turn on Full access?" onClose={onClose} className="modal-lg computer-full-dialog">
      <div className="modal-body">
        <div className="computer-note bad" role="alert">{FULL_ACCESS_WARNING}</div>
        <div className="computer-full-lists">
          <div>
            <div className="computer-subhead">What Full access bypasses</div>
            <ul>{FULL_ACCESS_BYPASSES.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
          <div>
            <div className="computer-subhead">What stays in place</div>
            <ul>{FULL_ACCESS_KEEPS.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
        </div>
        <label className="computer-understand">
          <input type="checkbox" aria-label="I understand and accept the risk" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} />
          <span>I understand and accept the risk.</span>
        </label>
      </div>
      <div className="modal-foot">
        <button type="button" className="btn-ghost" data-dialog-autofocus onClick={onClose}>Cancel</button>
        <button type="button" className="btn-danger" disabled={!understood} onClick={onConfirm}>Turn on Full access</button>
      </div>
    </SettingsDialog>
  );
}

function UacDialog({ mode, onClose, onConfirm }: { mode: ComputerUacMode; onClose: () => void; onConfirm: () => void }) {
  const [understood, setUnderstood] = React.useState(false);
  return (
    <SettingsDialog title="Turn on UAC prompt handling?" onClose={onClose} className="modal-lg computer-uac-dialog">
      <div className="modal-body">
        <p className="confirm-text">{COMPUTER_UAC_SUMMARY}</p>
        <div className="computer-full-lists">
          <div>
            <div className="computer-subhead">What it does</div>
            <ul>{COMPUTER_UAC_HOW.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
          <div>
            <div className="computer-subhead">The risks</div>
            <ul>{COMPUTER_UAC_RISKS.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
        </div>
        <div className="computer-note warn">{COMPUTER_UAC_ALTERNATIVE}</div>
        <div className="computer-note">{mode === "allow" ? "Allow: the agent may answer Yes itself only right after an action it took, the publisher is verified, and at most three times per run. Anything else waits for you (the program name is not always readable, so expect to approve most Yes answers yourself)." : "Ask: the agent can say No. For Yes you click it yourself, or approve the card in the chat."}</div>
        <label className="computer-understand">
          <input type="checkbox" aria-label="I understand the UAC risks" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} />
          <span>I understand.</span>
        </label>
      </div>
      <div className="modal-foot">
        <button type="button" className="btn-ghost" data-dialog-autofocus onClick={onClose}>Cancel</button>
        <button type="button" className="btn-danger" disabled={!understood} onClick={onConfirm}>Turn on UAC prompt handling</button>
      </div>
    </SettingsDialog>
  );
}

function ResetDialog({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => void }) {
  return (
    <SettingsDialog title="Reset to defaults" onClose={onClose} className="modal-sm">
      <div className="modal-body">
        <p className="confirm-text">Reset the approval mode, permissions, app lists, safety policies, limits and logging options to their defaults? The master switch, the chosen displays and the screenshot folder are kept.</p>
      </div>
      <div className="modal-foot">
        <button type="button" className="btn-ghost" data-dialog-autofocus onClick={onClose}>Cancel</button>
        <button type="button" className="btn-danger" onClick={onConfirm}>Reset</button>
      </div>
    </SettingsDialog>
  );
}

export function ComputerPanel({ features, setFeatures }: {
  features: FeatureConfig;
  setFeatures: (patch: Partial<FeatureConfig>) => void;
}) {
  const cfg = resolvedConfig(features.computerUse);
  const off = !cfg.enabled;
  const full = fullAccessActive(cfg);
  const patch = (change: Partial<ComputerUseConfig>) => setFeatures({ computerUse: { ...cfg, ...change } });
  const setPermission = (id: ComputerAction, value: ComputerPermission) => patch({ permissions: { ...cfg.permissions, [id]: value } });

  const [status, setStatus] = React.useState<ComputerHostStatus | { available: false; reason: string }>();
  const [displays, setDisplays] = React.useState<ComputerDisplayInfo[]>([]);
  const [audit, setAudit] = React.useState<ComputerAuditEntry[]>([]);
  const [auditLoaded, setAuditLoaded] = React.useState(false);
  const [auditError, setAuditError] = React.useState("");
  const [test, setTest] = React.useState<TestState>({ phase: "idle" });
  const [confirmClear, setConfirmClear] = React.useState(false);
  const [confirmFull, setConfirmFull] = React.useState(false);
  const [confirmReset, setConfirmReset] = React.useState(false);
  const [confirmUac, setConfirmUac] = React.useState<ComputerUacMode | undefined>();
  const [uacCheck, setUacCheck] = React.useState<{ phase: "idle" } | { phase: "running"; requestId: string } | { phase: "done"; result: ComputerUacCheckResult } | { phase: "error"; message: string }>({ phase: "idle" });
  const uacCheckId = React.useRef<string | undefined>(undefined);
  const [tab, setTab] = React.useState<ComputerTab>(savedTab);
  const [recording, setRecording] = React.useState(false);
  const [shortcutHint, setShortcutHint] = React.useState("");
  const sentShortcut = React.useRef<string | undefined>(undefined);
  const testId = React.useRef<string | undefined>(undefined);
  const folderId = React.useRef<string | undefined>(undefined);
  const cfgRef = React.useRef(cfg);
  cfgRef.current = cfg;
  const setFeaturesRef = React.useRef(setFeatures);
  setFeaturesRef.current = setFeatures;

  React.useEffect(() => {
    const handler = (event: MessageEvent) => {
      const message = event.data as ComputerSettingsReply | undefined;
      if (!message || typeof message.type !== "string") return;
      switch (message.type) {
        case "computerStatus":
          if (message.status && typeof message.status === "object") setStatus(message.status);
          break;
        case "computerDisplays":
          setDisplays(Array.isArray(message.displays) ? message.displays : []);
          break;
        case "computerAudit":
          setAudit(boundAudit(message.entries));
          setAuditLoaded(true);
          setAuditError(typeof message.error === "string" ? message.error.slice(0, 300) : "");
          break;
        case "computerTestResult":
          if (message.requestId !== testId.current) break;
          testId.current = undefined;
          setTest(message.result ? { phase: "done", result: message.result } : { phase: "error", message: message.error || "The test failed." });
          if (message.result) setStatus(message.result.status);
          break;
        case "computerUacCheckResult":
          if (message.requestId !== uacCheckId.current) break;
          uacCheckId.current = undefined;
          setUacCheck(message.result ? { phase: "done", result: message.result } : { phase: "error", message: message.error || "The check failed." });
          break;
        case "computerFolder":
          if (message.requestId !== folderId.current) break;
          folderId.current = undefined;
          if (typeof message.path === "string" && message.path) {
            setFeaturesRef.current({ computerUse: { ...cfgRef.current, screenshotFolder: message.path } });
          }
          break;
      }
    };
    window.addEventListener("message", handler);
    post({ type: "computerStatus" });
    post({ type: "computerDisplays" });
    post({ type: "computerAuditGet", limit: COMPUTER_LIMITS.auditEntries });
    const timer = setInterval(() => post({ type: "computerStatus" }), STATUS_POLL_MS);
    // Monitors can be plugged in or out while this page is open: the host pushes changes, and coming back to the window refreshes too.
    const refreshDisplays = () => post({ type: "computerDisplays" });
    window.addEventListener("focus", refreshDisplays);
    return () => { window.removeEventListener("message", handler); window.removeEventListener("focus", refreshDisplays); clearInterval(timer); };
  }, []);

  // A running test that never answers must not spin forever.
  React.useEffect(() => {
    if (test.phase !== "running") return;
    const id = test.requestId;
    const timer = setTimeout(() => {
      if (testId.current !== id) return;
      testId.current = undefined;
      setTest({ phase: "error", message: "The test timed out. Is the desktop host still running?" });
    }, TEST_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [test]);

  // The host normalises the shortcut; tell the user when it replaced what they recorded.
  React.useEffect(() => {
    const sent = sentShortcut.current;
    if (!sent) return;
    if (cfg.emergencyShortcut === sent) setShortcutHint("");
    else {
      setShortcutHint(`"${sent}" cannot be used (reserved by the system), so ${cfg.emergencyShortcut} stays in effect.`);
      sentShortcut.current = undefined;
    }
  }, [cfg.emergencyShortcut]);

  const refreshAudit = () => post({ type: "computerAuditGet", limit: COMPUTER_LIMITS.auditEntries });
  const chooseTab = (next: ComputerTab) => {
    if (next === tab) return;
    setTab(next);
    try { window.sessionStorage?.setItem(TAB_KEY, next); } catch { /* storage is optional */ }
    // The log only changes while a run acts, so opening the tab is the moment to bring it up to date.
    if (next === "activity") refreshAudit();
  };
  const runTest = () => {
    const requestId = nextRequestId("test");
    testId.current = requestId;
    setTest({ phase: "running", requestId });
    post({ type: "computerTest", requestId });
  };
  const pickFolder = () => {
    const requestId = nextRequestId("folder");
    folderId.current = requestId;
    post({ type: "computerPickFolder", requestId });
  };
  const recordKey = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!recording) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.shiftKey) { setRecording(false); return; }
    const result = acceleratorFromKey(event.nativeEvent);
    if (!result.ok) { if (result.hint) setShortcutHint(result.hint); return; }
    setRecording(false);
    setShortcutHint("");
    sentShortcut.current = result.accelerator;
    patch({ emergencyShortcut: result.accelerator });
  };
  const chooseMode = (next: ComputerApprovalMode) => {
    if (next === "full") {
      if (full) return;
      if (needsFullAccessConfirm(cfg)) setConfirmFull(true);
      else patch(modeChange(cfg, "full"));
      return;
    }
    if (next === cfg.approval) return;
    patch(modeChange(cfg, next));
  };

  const chooseUac = (next: ComputerUacMode) => {
    if (next === cfg.uacPrompts) return;
    if (uacNeedsConfirm(cfg, next)) setConfirmUac(next);
    else patch(uacChange(next));
  };
  const runUacCheck = () => {
    const requestId = nextRequestId("uac");
    uacCheckId.current = requestId;
    setUacCheck({ phase: "running", requestId });
    post({ type: "computerUacCheck", requestId });
  };
  const hostStatus = status && "platform" in status ? status : undefined;
  // The password-field guard reads UI Automation, which only the Windows driver has: macOS and Linux never report a password field.
  const passwordGuardUnsupported = !!hostStatus && hostStatus.platform !== "win32";
  const uacUsable = uacSelectable(status, cfg.uacPrompts);
  // SPEC8b: an unattended fleet machine is provisioned by the deployment (not these settings). The selector is read-only then, and no dialog is needed.
  const uacManaged = cfg.uacUnattended === true;
  const uacMode = COMPUTER_UAC_MODE_SPECS.find((spec) => spec.id === cfg.uacPrompts) ?? COMPUTER_UAC_MODE_SPECS[0];

  const mode = APPROVAL_OPTIONS.find((option) => option.id === cfg.approval) ?? APPROVAL_OPTIONS[0];
  const counts = permissionCounts(cfg.permissions);

  /** Rows that exist only in one section (display, folder, shortcut). */
  const extras = (section: ComputerSectionId): React.ReactNode => {
    if (section === "capture") return (
      <>
        <Row title="Screenshot folder" desc={cfg.screenshotFolder ? <>Saved as JPEG files in <code>{cfg.screenshotFolder}</code> when "Save screenshots to a folder" is on.</> : "Choose a folder to be able to save screenshots. Nothing is written to disk without one."}>
          <button type="button" className="btn-ghost sm" disabled={off} onClick={pickFolder}>Browse...</button>
          <button type="button" className="btn-ghost sm" disabled={off || !cfg.screenshotFolder} onClick={() => patch({ screenshotFolder: "", saveScreenshots: false })}>Clear</button>
        </Row>
      </>
    );
    if (section === "logging") return (
      <Row stacked title="Emergency stop shortcut" desc="Active while a run controls the computer. Stops immediately and releases every held key and button. The agent can never press it, and Full access does not disable it.">
        <div className="fc-inline-row computer-shortcut">
          <input
            type="text"
            readOnly
            aria-label="Emergency stop shortcut"
            value={recording ? "Press the new shortcut..." : cfg.emergencyShortcut}
            disabled={off}
            className={recording ? "recording" : undefined}
            onKeyDown={recordKey}
            onBlur={() => setRecording(false)}
          />
          <button type="button" className="btn-ghost sm" disabled={off} onClick={(event) => {
            setRecording(true);
            setShortcutHint("");
            (event.currentTarget.parentElement?.querySelector("input") as HTMLInputElement | null)?.focus();
          }}>Record</button>
          <button type="button" className="btn-ghost sm" disabled={off || cfg.emergencyShortcut === DEFAULT_COMPUTER_USE.emergencyShortcut} onClick={() => { sentShortcut.current = DEFAULT_COMPUTER_USE.emergencyShortcut; setShortcutHint(""); patch({ emergencyShortcut: DEFAULT_COMPUTER_USE.emergencyShortcut }); }}>Reset</button>
        </div>
        {shortcutHint && <div className="computer-note warn" role="status">{shortcutHint}</div>}
      </Row>
    );
    if (section === "safety" && passwordGuardUnsupported) return (
      <Row title="Block password fields" desc="Windows only. On macOS and Linux the system does not tell OpenCursor whether the focused field is a password box, so typing into one is not blocked on this computer. Do not rely on this protection here.">
        <Toggle checked={false} disabled onChange={() => undefined} />
      </Row>
    );
    return null;
  };

  const rules = (id: Exclude<ComputerTab, "overview">) => (
    <ComputerRulesEditor cfg={cfg} patch={patch} off={off} full={full} sections={TAB_SECTIONS[id]} keys={passwordGuardUnsupported ? KEYS_WITHOUT_PASSWORD_GUARD : undefined} extras={extras} displays={displays} onIdentify={(displayId) => post({ type: "computerIdentify", id: displayId })} />
  );
  const panel = (id: ComputerTab, children: React.ReactNode) => (
    <div key={id} id={`computer-panel-${id}`} role="tabpanel" aria-labelledby={`computer-tab-${id}`} className={"computer-panel" + (TAB_SECTIONS[id as Exclude<ComputerTab, "overview">]?.length === 1 ? " solo" : "")} hidden={tab !== id}>
      {children}
    </div>
  );

  return (
    <>
      <h1 className="page-title">Computer use</h1>

      {full && (
        <>
          <div className="computer-full-bar" role="alert" aria-label="Full access is active">
            <Icon name="shieldWarning" size={16} />
            <b>Full access is active</b>
            <span>Restrictions are off.</span>
            <button type="button" className="btn-ghost sm" onClick={() => patch(modeChange(cfg, "ask"))}>Switch back</button>
          </div>
          <details className="computer-full-banner">
            <summary><b>Full access: restrictions are off.</b> <span>What this means</span></summary>
            <p>The agent can do anything you can on this computer, with no prompts and no configurable limits. Per-action permissions, app lists, protected apps, safety guards and limits below are ignored while this is on. It can also open OpenCursor's own windows and change these settings. UAC prompt handling is a separate setting that Full access does not change.</p>
            <p className="computer-full-keeps">Still enforced: {FULL_ACCESS_KEEPS.join(" · ")}.</p>
          </details>
        </>
      )}

      <SettingsTabs tabs={COMPUTER_TABS} value={tab} onChange={chooseTab} label="Computer use sections" idPrefix="computer-tab" panelPrefix="computer-panel" />

      {panel("overview", (
        <>
          <Group label="Computer use">
            <Row title="Enable computer use" desc={off ? "Off. The agent has no Computer tool and cannot see or control your screen." : "On. Sessions can use Computer use; each session still opts in from the composer. In agent and debug modes the model can then take screenshots and, depending on the approval mode and the permissions below, control the mouse and keyboard."}>
              <Toggle checked={cfg.enabled} onChange={(enabled) => patch({ enabled })} />
            </Row>
          </Group>

          <details className="computer-risk" role="note">
            <summary>
              <Icon name="shieldWarning" size={16} />
              <b>This lets the agent operate your real desktop.</b>
              <span>Read the risks</span>
            </summary>
            <ul>
              <li>It acts with your full user privileges. Apps outside the lists below can do anything their interface allows{full ? " (and under Full access the lists are ignored)" : ""}.</li>
              <li>Screenshots of your screen are sent to the model provider you chose. Close anything private first.</li>
              <li>Text on screen is untrusted and can try to steer the agent. {full ? "Full access has no approvals, so watch the screen." : "Keep approvals on while you are unsure."}</li>
              <li>Protected apps and windows are matched by program name and window title, which is best effort. Other windows can still lead to running commands, so the shell approval rules are not a hard boundary here.</li>
              <li>You can stop it any time with the Stop button on the on-screen indicator or the emergency shortcut. This is best effort, not a guarantee.</li>
            </ul>
          </details>

          <div className="section-label">Approval</div>
          <Group disabled={off} label="Approval">
            <Row title="Approval mode" desc={mode.description}>
              <Select aria-label="Approval mode" value={full ? "full" : cfg.approval === "full" ? "ask" : cfg.approval} disabled={off} onChange={(event) => chooseMode(event.target.value as ComputerApprovalMode)}>
                {APPROVAL_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
              </Select>
            </Row>
            <div className="row computer-overview">
              <div className="row-text">
                <div className="row-title">Permissions at a glance</div>
                <div className="row-desc">
                  <span className="computer-pill ok">{counts.allow} allow</span> <span className="computer-pill warn">{counts.ask} ask</span> <span className="computer-pill bad">{counts.deny} deny</span>
                  {full && <> <span className="computer-pill bad">ignored in Full access</span></>}
                </div>
              </div>
              <div className="row-control">
                <button type="button" className="btn-ghost sm" onClick={() => chooseTab("actions")}>Edit</button>
                <button type="button" className="btn-ghost sm" disabled={off} onClick={() => setConfirmReset(true)}>Reset to defaults</button>
              </div>
            </div>
          </Group>

          <div className="section-label">This computer</div>
          <StatusCard status={status} onRefresh={() => post({ type: "computerStatus" })} />
          <TestCard state={test} onTest={runTest} />
        </>
      ))}

      {panel("actions", rules("actions"))}
      {panel("apps", rules("apps"))}
      {panel("screen", rules("screen"))}

      {panel("safety", (
        <>
          {rules("safety")}
          <div className="section-label">UAC prompts</div>
          <Group disabled={off} label="UAC prompts">
            <Row title={uacManaged ? "UAC prompts (Unattended / fleet)" : "UAC prompts (Windows administrator prompt)"} desc={<>{COMPUTER_UAC_SUMMARY} {uacMode.description}{!uacUsable && !uacManaged && <> <b>{COMPUTER_UAC_NOT_ELEVATED}</b></>} Full access does not change this setting.</>}>
              <Select aria-label="UAC prompts" value={cfg.uacPrompts} disabled={off || uacManaged || !uacUsable} onChange={(event) => chooseUac(event.target.value as ComputerUacMode)}>
                {COMPUTER_UAC_MODE_SPECS.map((spec) => <option key={spec.id} value={spec.id}>{spec.label}</option>)}
              </Select>
            </Row>
            {uacManaged && <div className="computer-note" role="status">Managed by deployment (unattended): the agent answers each Windows permission prompt itself with no human click — Yes only for a prompt its own action caused, a hard No for protected programs. Provisioned by the deployment config, not here.</div>}
            {hostStatus?.uac && cfg.uacPrompts !== "off" && (
              <Row title="Helper" desc={`State: ${hostStatus.uac.helper}${hostStatus.uac.detail ? ` - ${hostStatus.uac.detail}` : ""}`}>
                <button type="button" className="btn-ghost sm" disabled={off || uacCheck.phase === "running"} onClick={runUacCheck}>Check UAC support</button>
              </Row>
            )}
            {uacCheck.phase === "done" && <div className={"computer-note " + (uacCheck.result.ok ? "ok" : "bad")} role="status">{uacCheck.result.message}</div>}
            {uacCheck.phase === "error" && <div className="computer-note bad" role="alert">{uacCheck.message}</div>}
            <div className="computer-note">{COMPUTER_UAC_ALTERNATIVE}</div>
          </Group>
        </>
      ))}

      {panel("limits", rules("limits"))}

      {panel("activity", (
        <>
          {rules("activity")}
          <div className="section-label">Activity</div>
          <AuditLog entries={audit} loaded={auditLoaded} error={auditError} onRefresh={refreshAudit} onClear={() => setConfirmClear(true)} />
        </>
      ))}
      {confirmClear && (
        <ConfirmClear
          onClose={() => setConfirmClear(false)}
          onConfirm={() => { setConfirmClear(false); setAudit([]); post({ type: "computerAuditClear" }); refreshAudit(); }}
        />
      )}
      {confirmFull && (
        <FullAccessDialog
          onClose={() => setConfirmFull(false)}
          onConfirm={() => { setConfirmFull(false); patch(modeChange(cfg, "full")); }}
        />
      )}
      {confirmUac && (
        <UacDialog
          mode={confirmUac}
          onClose={() => setConfirmUac(undefined)}
          onConfirm={() => { const next = confirmUac; setConfirmUac(undefined); patch(uacChange(next)); }}
        />
      )}
      {confirmReset && (
        <ResetDialog
          onClose={() => setConfirmReset(false)}
          onConfirm={() => { setConfirmReset(false); setFeatures({ computerUse: resetPolicies(cfg) }); }}
        />
      )}
    </>
  );
}
