/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Catalogue of every permission and policy of the Computer tool: ids, labels, descriptions, defaults and the
// Settings > Computer use layout. Pure data (no Node, no Electron) so packages/ui renders the page from it and
// the core / desktop host enforce the same keys. PERMS.md documents the contract.
import {
  COMPUTER_LIMITS, DEFAULT_BLOCKED_APPS, DEFAULT_COMPUTER_USE,
  type ComputerAction, type ComputerApprovalMode, type ComputerPermission, type ComputerUseConfig,
} from "./types";

export type ComputerSectionId = "actions" | "apps" | "clipboard" | "capture" | "safety" | "limits" | "logging";

export const COMPUTER_SECTIONS: ReadonlyArray<{ id: ComputerSectionId; label: string; description: string }> = [
  { id: "actions", label: "Actions & input", description: "Mouse, keyboard and waiting. Each action can be allowed, ask every time, or denied." },
  { id: "apps", label: "Apps & windows", description: "Listing, focusing and launching apps, and which apps the agent may touch." },
  { id: "clipboard", label: "Clipboard", description: "Reading and writing the system clipboard." },
  { id: "capture", label: "Screen capture", description: "What the agent can see, and how screenshots are produced and kept." },
  { id: "safety", label: "Safety policies", description: "Guards that protect sensitive windows, fields and shortcuts." },
  { id: "limits", label: "Limits", description: "Caps on how much the agent can do and how fast. Unlimited removes that cap; the emergency stop always works." },
  { id: "logging", label: "Logging & visibility", description: "The audit log, the on-screen indicator and the emergency stop." },
];

// ---------------------------------------------------------------- per-action permissions

export interface ComputerPermissionSpec {
  id: ComputerAction;
  label: string;
  description: string;
  section: "actions" | "apps" | "clipboard" | "capture";
  /** Sub-heading inside the section. */
  group: string;
  /** Default decision; preserves the behaviour before permissions existed. */
  default: ComputerPermission;
  risk: "low" | "medium" | "high";
}

const p = (id: ComputerAction, label: string, description: string, section: ComputerPermissionSpec["section"], group: string, risk: ComputerPermissionSpec["risk"]): ComputerPermissionSpec =>
  ({ id, label, description, section, group, default: DEFAULT_COMPUTER_USE.permissions[id], risk });

export const COMPUTER_PERMISSION_SPECS: readonly ComputerPermissionSpec[] = [
  p("screenshot", "Take screenshots", "See the screen, a display, a window or a region.", "capture", "Seeing the screen", "low"),
  p("zoom", "Zoom into a region", "Take a closer look at part of the latest screenshot.", "capture", "Seeing the screen", "low"),
  p("cursor_position", "Read cursor position", "Ask where the mouse pointer is.", "capture", "Seeing the screen", "low"),
  p("list_displays", "List displays", "Read the monitors, their sizes and which is primary.", "capture", "Seeing the screen", "low"),

  p("mouse_move", "Move the mouse", "Move the pointer without clicking (hover).", "actions", "Mouse", "low"),
  p("left_click", "Left click", "Click with the primary button; may hold ctrl, shift or alt.", "actions", "Mouse", "medium"),
  p("right_click", "Right click", "Open context menus.", "actions", "Mouse", "medium"),
  p("middle_click", "Middle click", "Click with the middle button.", "actions", "Mouse", "medium"),
  p("double_click", "Double click", "Open files, folders and apps.", "actions", "Mouse", "medium"),
  p("triple_click", "Triple click", "Select a whole line or paragraph.", "actions", "Mouse", "medium"),
  p("left_mouse_down", "Press mouse button", "Hold the left button down (manual drags).", "actions", "Mouse", "medium"),
  p("left_mouse_up", "Release mouse button", "Release the left button.", "actions", "Mouse", "medium"),
  p("left_click_drag", "Drag and drop", "Press, move and release to drag items or select text.", "actions", "Mouse", "medium"),
  p("scroll", "Scroll", "Turn the mouse wheel at a point.", "actions", "Mouse", "low"),

  p("type", "Type text", "Enter text with the keyboard into the focused field.", "actions", "Keyboard", "high"),
  p("key", "Press keys and shortcuts", "Press one key or a chord such as ctrl+s.", "actions", "Keyboard", "high"),
  p("hold_key", "Hold keys", "Hold a key or chord down for a few seconds.", "actions", "Keyboard", "medium"),
  p("wait", "Wait", "Pause so the screen can settle.", "actions", "Utility", "low"),

  p("list_windows", "List windows", "Read open window titles, apps and positions.", "apps", "Windows", "low"),
  p("focus_window", "Focus windows", "Bring a listed window to the front.", "apps", "Windows", "medium"),
  p("open_application", "Open applications", "Launch an installed app by its name.", "apps", "Apps", "high"),

  p("read_clipboard", "Read the clipboard", "Read the text currently on the clipboard (may contain secrets).", "clipboard", "Clipboard", "high"),
  p("write_clipboard", "Write the clipboard", "Replace the clipboard text.", "clipboard", "Clipboard", "medium"),

  p("uac_respond", "Answer UAC prompts", "Answer the Windows administrator permission prompt (Yes or No). Needs \"UAC prompts\" below to be on and OpenCursor to run as administrator; Full access does not change it.", "apps", "Windows permission prompt", "high"),
];

// ---------------------------------------------------------------- toggles

type BooleanKey = {
  [K in keyof ComputerUseConfig]: ComputerUseConfig[K] extends boolean ? K : never;
}[keyof ComputerUseConfig];

export interface ComputerToggleSpec {
  key: BooleanKey;
  label: string;
  description: string;
  section: ComputerSectionId;
  default: boolean;
  /** The value that is the protective one (shown as such in the UI). */
  safe: boolean;
  /** Full access ignores this toggle (the protection is off while Full access is active). */
  bypassedByFull: boolean;
}

const t = (key: BooleanKey, label: string, description: string, section: ComputerSectionId, safe: boolean, bypassedByFull: boolean): ComputerToggleSpec =>
  ({ key, label, description, section, default: DEFAULT_COMPUTER_USE[key], safe, bypassedByFull });

export const COMPUTER_TOGGLE_SPECS: readonly ComputerToggleSpec[] = [
  t("blockPasswordFields", "Block password fields", "Refuse typing or keys into a field the system reports as a password box.", "safety", true, true),
  t("blockLaunchers", "Block system launchers", "Refuse input to the Start menu, search and desktop launchers, which start apps outside your approvals.", "safety", true, true),
  t("blockWinKeys", "Block the Windows / Command key", "Refuse Win+R, Cmd+Space and any chord with the Windows, Command or Super key.", "safety", true, true),
  t("blockDangerousChords", "Block dangerous shortcuts", "Refuse Ctrl+Alt+Delete, Ctrl+Esc, Ctrl+Shift+Esc, Alt+F1, Alt+F2, Alt+Space and Ctrl+Alt+T.", "safety", true, true),
  t("requireKnownWindow", "Require an identifiable window", "Refuse keyboard and mouse input when the system cannot tell which window would receive it.", "safety", true, true),
  t("closeNeedsAllowlist", "Alt+F4 only on allowed apps", "Closing the foreground window is only permitted for apps in the allowed list.", "safety", true, true),
  t("allowSelf", "Allow controlling OpenCursor itself", "Let the agent click and type in OpenCursor's own windows.", "safety", false, true),
  t("allowTerminals", "Allow terminals and command surfaces", "Let the agent act in terminals, Task Manager, registry editor and IDEs with embedded terminals.", "safety", false, true),
  t("maskProtectedApps", "Hide protected apps from screenshots", "Paint blocked and denied apps black in screenshots and leave them out of window lists.", "capture", true, true),
  t("saveScreenshots", "Save screenshots to a folder", "Write every screenshot the model sees to disk. Off by default: screenshots are never kept otherwise.", "capture", false, false),
  t("auditLog", "Keep an audit log", "Record each action (what, where, allowed or refused) in a local file you can review. Full access always keeps it.", "logging", true, false),
  t("logTypedText", "Record typed text in the audit log", "Store what was typed (never for password fields). Off: only the character count.", "logging", false, false),
  t("showIndicator", "Show the on-screen indicator", "Always-on-top pill with a Stop button while the agent controls the computer. Full access always shows it.", "logging", true, false),
  t("reconfirmFullAccess", "Confirm Full access again each time", "Show the warning dialog again whenever Full access is selected and after the app restarts.", "safety", true, false),
];

// ---------------------------------------------------------------- numbers

type NumberKey = {
  [K in keyof ComputerUseConfig]: ComputerUseConfig[K] extends number ? K : never;
}[keyof ComputerUseConfig];

export interface ComputerNumberSpec {
  key: NumberKey;
  label: string;
  description: string;
  section: ComputerSectionId;
  unit: string;
  min: number;
  max: number;
  step: number;
  default: number;
  /** Full access ignores this limit (the technical ceiling in COMPUTER_LIMITS still applies). */
  bypassedByFull: boolean;
  /** The stored value 0 means Unlimited (see limits.ts). Absent: the limit cannot be switched off. */
  unlimited?: { label: string; hint: string };
}

const UNLIMITED = { label: "Unlimited", hint: "No cap. The emergency stop always works." };
const n = (key: NumberKey, label: string, description: string, section: ComputerSectionId, unit: string, range: readonly [number, number], step: number, bypassedByFull: boolean, unlimited?: ComputerNumberSpec["unlimited"]): ComputerNumberSpec =>
  ({ key, label, description, section, unit, min: range[0], max: range[1], step, default: DEFAULT_COMPUTER_USE[key], bypassedByFull, ...(unlimited ? { unlimited } : {}) });

export const COMPUTER_NUMBER_SPECS: readonly ComputerNumberSpec[] = [
  n("maxActionsPerRun", "Actions per run", "The agent stops after this many actions in one run and asks you whether to continue.", "limits", "actions", COMPUTER_LIMITS.maxActionsPerRun, 1, true, UNLIMITED),
  n("maxActionsPerMinute", "Actions per minute", "Rate limit over a rolling minute.", "limits", "actions/min", COMPUTER_LIMITS.maxActionsPerMinute, 1, true, UNLIMITED),
  n("maxTypeChars", "Characters per type call", "Longest text typed in one call.", "limits", "characters", [1, COMPUTER_LIMITS.typeChars], 100, true, UNLIMITED),
  n("maxClipboardChars", "Clipboard characters", "Longest clipboard text read or written in one call.", "limits", "characters", [100, COMPUTER_LIMITS.clipboardChars], 100, true, UNLIMITED),
  n("maxScrollTicks", "Scroll ticks per call", "Most wheel ticks in one scroll.", "limits", "ticks", COMPUTER_LIMITS.scrollTicks as readonly [number, number], 1, true, UNLIMITED),
  n("maxWaitSeconds", "Longest wait", "Longest single wait.", "limits", "s", [1, COMPUTER_LIMITS.waitSeconds[1]], 1, true, UNLIMITED),
  n("maxHoldSeconds", "Longest key hold", "Longest hold_key.", "limits", "s", [1, COMPUTER_LIMITS.holdSeconds[1]], 1, true, UNLIMITED),
  n("stepDelayMs", "Pause after each action", "Fixed pause before the automatic screenshot. 0 (default) is fastest: the agent decides when to wait, or passes settle_ms.", "limits", "ms", COMPUTER_LIMITS.stepDelayMs, 50, false),
  n("maxBatchActions", "Steps per batch", "Most actions the agent may chain in one batch call (they run without a model round trip).", "limits", "steps", COMPUTER_LIMITS.maxBatchActions, 1, true, UNLIMITED),
  n("inactivityTimeoutSec", "Inactivity timeout", "A run that calls the tool no more for this long is treated as abandoned: the indicator and emergency shortcut are released.", "limits", "s", COMPUTER_LIMITS.inactivityTimeoutSec, 1, false, { label: "Never", hint: "No dead-run guard: the indicator and shortcut are only released when the run ends or you press Stop." }),
  n("maxEdge", "Screenshot size", "Longest edge of the screenshot the model sees.", "capture", "px", COMPUTER_LIMITS.maxEdge, 64, false, { label: "Native", hint: "Native resolution: no downscaling (images that are too large are still reduced automatically)." }),
  n("quality", "Screenshot quality", "JPEG quality of model screenshots.", "capture", "%", COMPUTER_LIMITS.quality, 5, false),
];

// ---------------------------------------------------------------- choices

export interface ComputerChoiceSpec<K extends "autoScreenshot" | "pointerMotion"> {
  key: K;
  label: string;
  description: string;
  section: ComputerSectionId;
  options: ReadonlyArray<{ value: ComputerUseConfig[K]; label: string; description: string }>;
}

export const COMPUTER_AUTO_SCREENSHOT_SPEC: ComputerChoiceSpec<"autoScreenshot"> = {
  key: "autoScreenshot", label: "Screenshot after input actions", section: "capture",
  description: "What an action returns besides text. The agent can always ask for a screenshot itself.",
  options: [
    { value: "off", label: "Never", description: "Text only: fastest, the agent takes a screenshot when it needs one." },
    { value: "on-change", label: "Only when the screen changed", description: "Fast and cheap: identical frames are skipped." },
    { value: "always", label: "Always", description: "A fresh screenshot after every input action." },
  ],
};

export const COMPUTER_POINTER_MOTION_SPEC: ComputerChoiceSpec<"pointerMotion"> = {
  key: "pointerMotion", label: "Pointer movement", section: "capture",
  description: "How the pointer travels to a target before it clicks.",
  options: [
    { value: "instant", label: "Instant", description: "Jump straight to the target (fastest)." },
    { value: "smooth", label: "Smooth", description: "Glide to the target like a person (about 110 ms)." },
  ],
};

// ---------------------------------------------------------------- lists

export interface ComputerListSpec {
  key: "allowedApps" | "deniedApps" | "blockedApps";
  label: string;
  description: string;
  section: ComputerSectionId;
  default: readonly string[];
  bypassedByFull: boolean;
}

export const COMPUTER_LIST_SPECS: readonly ComputerListSpec[] = [
  { key: "allowedApps", label: "Allowed apps", description: "Apps the agent may control without asking. With approval \"Automatic\", a non-empty list refuses every other app. Entries: \"notepad\", \"notepad.exe\", \"title:*Invoice*\".", section: "apps", default: [], bypassedByFull: true },
  { key: "deniedApps", label: "Denied apps", description: "Apps the agent may never control, or capture with a window screenshot. Wins over the allowed list. Hiding them from full-screen screenshots and window lists depends on \"Hide protected apps from screenshots\".", section: "apps", default: [], bypassedByFull: true },
  { key: "blockedApps", label: "Protected sensitive apps", description: "Password managers and OS security prompts: always refused, and window screenshots of them are refused. Hiding them from full-screen screenshots depends on \"Hide protected apps from screenshots\". Edit with care.", section: "safety", default: DEFAULT_BLOCKED_APPS, bypassedByFull: true },
];

// ---------------------------------------------------------------- approval modes

export interface ComputerApprovalModeSpec { id: ComputerApprovalMode; label: string; description: string; danger?: boolean }

export const COMPUTER_APPROVAL_MODES: readonly ComputerApprovalModeSpec[] = [
  { id: "ask", label: "Ask for every action", description: "Every input action needs your approval in the chat. Screenshots do not." },
  { id: "new-apps", label: "Ask for new apps", description: "Runs freely, but asks once before touching an app that is not in the allowed list." },
  { id: "auto", label: "Automatic", description: "No prompts. A non-empty allowed list refuses every other app. Denied and protected apps stay refused." },
  { id: "full", label: "Full access (bypass all restrictions)", description: "No prompts and no restrictions: the agent can do anything on this computer that you can.", danger: true },
];

// ---------------------------------------------------------------- always-on rules and Full access

export interface ComputerFixedPolicy { id: string; label: string; description: string; bypassedByFull: boolean }

/** Rules that are not user-configurable. `bypassedByFull: false` rules hold in every mode. */
export const COMPUTER_FIXED_POLICIES: readonly ComputerFixedPolicy[] = [
  { id: "master", label: "Computer use switch", description: "While Computer use is off the agent does not even see the tool.", bypassedByFull: false },
  { id: "container", label: "Container execution mode", description: "Computer use is refused when the agent runs in a container.", bypassedByFull: false },
  { id: "emergency-stop", label: "Emergency stop", description: "The global shortcut, the indicator's Stop button and the settings Stop button always end the run. The agent can never press the shortcut.", bypassedByFull: false },
  { id: "host", label: "Unavailable or administrator host", description: "No input is sent when the platform driver is not ready. When OpenCursor runs as administrator computer use is refused, unless UAC prompt handling is on (then only normal, non-elevated windows can be controlled).", bypassedByFull: false },
  { id: "elevated-target", label: "Elevated windows", description: "Administrator windows are refused with an explanation: Windows would drop the input from a normal OpenCursor, and an elevated OpenCursor never drives other elevated windows (Full access included).", bypassedByFull: false },
  { id: "uac", label: "UAC prompts", description: "The agent sees and answers a Windows permission prompt only when \"UAC prompts\" is turned on and OpenCursor runs as administrator. It can always answer No; a Yes needs you in \"Ask\", and extra checks in \"Allow\". Lock screens, Ctrl+Alt+Del and password prompts are never touched. Full access changes none of this.", bypassedByFull: false },
  { id: "bad-input", label: "Input validation", description: "Coordinates must come from the latest screenshot, text may not contain control characters, app names may not be paths.", bypassedByFull: false },
  { id: "session-consent", label: "Screen access prompt", description: "Modes \"Ask\" and \"Ask for new apps\" ask once per chat before the first screenshot.", bypassedByFull: true },
  { id: "focus-change", label: "Typing aborts when focus moves", description: "Long text stops if another window takes focus while it is typed.", bypassedByFull: false },
];

/** Plain-language lists shown next to the Full access option and in its confirmation dialog. */
export const FULL_ACCESS_BYPASSES: readonly string[] = [
  "Approval prompts: no card for any action or app",
  "Per-action Allow / Ask / Deny permissions (everything is allowed)",
  "Allowed, denied and protected app lists, including password managers and security prompts",
  "Terminals, command surfaces and OpenCursor's own windows",
  "Password-field, launcher, Windows-key and dangerous-shortcut guards (Win+R, Alt+F4, Ctrl+Alt+T...)",
  "Configurable rate and size limits (actions per run and per minute, text, scroll, wait, hold); only the technical ceilings remain",
  "Screenshot masking of protected apps",
];

export const FULL_ACCESS_KEEPS: readonly string[] = [
  "The Computer use switch and container-mode refusal",
  "The emergency stop shortcut, the indicator's Stop button and the Stop button in Settings",
  "The audit log (always recorded) and the red on-screen indicator (always shown)",
  "Technical limits: administrator windows, an unavailable input driver and invalid coordinates or text are still refused",
];

export const FULL_ACCESS_WARNING =
  "Full access lets the AI control your mouse and keyboard, open any app, read the clipboard, type into any window (including terminals and password managers) and run shortcuts such as Win+R, with no approval prompts and no configurable limits. It can also open OpenCursor's own windows and change these settings, including the emergency-stop shortcut. A wrong or manipulated instruction can delete data, send messages, spend money or expose secrets. Use it only on a machine and session you are prepared to lose control of, and keep an eye on the screen.";

// ---------------------------------------------------------------- UAC prompt handling (Settings > Computer use > UAC prompts)

export interface ComputerUacModeSpec { id: "off" | "ask" | "allow"; label: string; description: string }

export const COMPUTER_UAC_MODE_SPECS: readonly ComputerUacModeSpec[] = [
  { id: "off", label: "Off", description: "The agent cannot see or answer the Windows permission prompt. Computer use stays refused while OpenCursor runs as administrator." },
  { id: "ask", label: "Ask", description: "The agent can see and describe the prompt and say No. For Yes you decide: click Yes on the prompt yourself, or approve the card in the chat." },
  { id: "allow", label: "Allow", description: "The agent may also answer Yes itself when it just started the program, the publisher is verified and it has not done so more than three times in this run." },
];

export const COMPUTER_UAC_SUMMARY =
  "When OpenCursor runs as administrator, the agent can see the Windows permission prompt (User Account Control) and answer Yes or No with the uac_respond action. It only works for prompts that come from normal windows the agent controls: an elevated OpenCursor never types into other administrator windows. This setting is separate from Full access.";

export const COMPUTER_UAC_HOW: readonly string[] = [
  "Creates a brief Windows service with SYSTEM rights, only when a prompt is showing, to reach the secure desktop where Windows draws the prompt, then removes it again. The service and its worker are transient: nothing stays installed, no registry value is changed, and both are stopped and deleted when the prompt is answered, on idle, on Stop, when OpenCursor closes, and swept away on the next launch after a crash.",
  "The worker only accepts a screenshot of the prompt, Yes and No. It cannot type text, send arbitrary clicks or keys, or touch the lock screen, Ctrl+Alt+Del or password prompts.",
  "It checks that the window is the real consent.exe and refuses a prompt that asks for credentials.",
  "Unattended (fleet) machines are provisioned by the operator (the deployment config, not these settings): the agent then decides Yes or No for each prompt with no human click, Yes only for a prompt its own action caused, and a hard No for protected programs such as the registry editor or a command shell.",
  "Every decision is written to the audit log with who decided.",
];

export const COMPUTER_UAC_RISKS: readonly string[] = [
  "A wrong Yes gives a program administrator rights on this computer.",
  "Text on the prompt (program name, publisher) can be crafted to mislead the agent. It is treated as untrusted data.",
  "Antivirus software may warn about the brief Windows service that is created with SYSTEM rights and then removed.",
  "Elevated programs run by a yes are outside any further control of OpenCursor.",
];

export const COMPUTER_UAC_ALTERNATIVE =
  "Alternative without a helper: in Local Security Policy > Local Policies > Security Options, set \"User Account Control: Behavior of the elevation prompt for administrators in Admin Approval Mode\" to \"Prompt for consent\" (not \"on the secure desktop\"). The prompt then appears on the normal desktop where it can be answered the same way. OpenCursor never changes this setting for you, and it makes UAC easier to spoof, so apply it only if you accept that.";

export const COMPUTER_UAC_NOT_ELEVATED = "Only used when OpenCursor runs as administrator (right-click OpenCursor > Run as administrator).";
