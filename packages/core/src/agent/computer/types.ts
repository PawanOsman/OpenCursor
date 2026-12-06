/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Contract of the "computer use" capability (OpenCursor Desktop only).
//
// packages/core never imports Electron. The agent tool (tools/computer.ts) talks to
// the machine through the narrow `ComputerHost` interface below; apps/desktop
// implements it in its main process (src/computer/*) and registers it with
// setComputerHost() (registry.ts) at startup. In the VS Code extension no host is
// registered, so the tool is unavailable and the settings page reports that.
//
// This file is pure types + constants: it is also imported by packages/ui (settings
// panel, chat rendering) and by apps/desktop, so it must stay free of Node,
// Electron, React and vscode imports. See SPEC2.md section B for the design.

// ---------------------------------------------------------------- geometry

export interface ComputerPoint { x: number; y: number }
export interface ComputerRect { x: number; y: number; width: number; height: number }
export interface ComputerSize { width: number; height: number }

// ---------------------------------------------------------------- settings (FeatureConfig.computerUse)

/**
 * ask       every input action (not screenshots) goes through the chat approval card, like Shell.
 * new-apps  actions run without a card, but the first action that targets an app that is not
 *           in `allowedApps` raises a one-time consent card (allow once / always allow this app).
 * auto      no cards; apps outside `allowedApps` are refused when that list is not empty. Denied and
 *           blocked apps are refused in every mode. On Windows an `allowedApps` entry only stands for a program running from
 *           %ProgramFiles%, %ProgramFiles(x86)%, %SystemRoot% or %LOCALAPPDATA%\Programs; the same name from elsewhere is asked about.
 * full      "Full access": no cards, no allow/deny/blocked lists, no per-action denies, no dangerous-chord
 *           guards, no rate limits. Only the master switch, container mode and the emergency stop remain.
 *           Takes effect only while `fullAccessAcknowledged` is true (see isFullAccess in policy.ts).
 */
export type ComputerApprovalMode = "ask" | "new-apps" | "auto" | "full";

/** Per-action permission. deny wins; ask raises a one-call consent card; allow runs (subject to the approval mode). */
export type ComputerPermission = "allow" | "ask" | "deny";

/**
 * UAC prompt handling (Windows, only while OpenCursor runs as administrator; see SPEC8-uac).
 * off    the agent cannot see or answer a UAC prompt (a prompt showing makes input fail with SECURE_DESKTOP).
 * ask    the agent can see and describe the prompt and answer No; a Yes needs a human (the card in the chat, or a click on the prompt itself).
 * allow  the agent may also answer Yes itself, subject to extra guards (see agent/computer/uac.ts).
 * Full access neither enables, implies nor bypasses this setting.
 */
export type ComputerUacMode = "off" | "ask" | "allow";
export const COMPUTER_UAC_MODES: readonly ComputerUacMode[] = ["off", "ask", "allow"];

export interface ComputerUseConfig {
  /** Master switch. Default false: the Computer tool does not exist for the model while off. */
  enabled: boolean;
  approval: ComputerApprovalMode;
  /** App patterns (see matchApp in policy.ts): "notepad", "notepad.exe", "title:*Invoice*". */
  allowedApps: string[];
  deniedApps: string[];
  /** Sensitive apps that are always refused and masked out of screenshots. Seeded with DEFAULT_BLOCKED_APPS. */
  blockedApps: string[];
  /** Allow acting on OpenCursor's own windows. */
  allowSelf: boolean;
  /** Allow acting on terminal emulators (TERMINAL_APPS). */
  allowTerminals: boolean;
  /**
   * LEGACY single display id ("" = primary). Kept for older readers; normalizeComputerUse derives it from displayScope/displays
   * (custom scope: the first selected id, else ""). New code reads displayScope + displays.
   */
  display: string;
  /** Which displays the agent sees: the primary one, all of them (one stitched image) or a custom selection. */
  displayScope: ComputerDisplayScope;
  /** Custom selection of display ids (OS ids), used when displayScope is "custom". Ids of disconnected displays are kept. */
  displays: string[];
  /** UAC prompt handling. Needs `uacAcknowledged`; effective only when OpenCursor runs as administrator. Default "off". */
  uacPrompts: ComputerUacMode;
  /** The user confirmed the UAC dialog. `uacPrompts` is forced back to "off" without it, and the flag is dropped when the mode goes back to "off". */
  uacAcknowledged: boolean;
  /**
   * Unattended fleet profile (SPEC8b): OPERATOR-PROVISIONED ONLY (derived from `setUacProvisioned`, which the desktop host sets from the
   * administrator-only HKLM\SOFTWARE\Policies\OpenCursor key; a stored value is ignored and nothing in the settings UI or any
   * agent/content-reachable channel can set it). When true, a provisioned machine satisfies the UAC acknowledgement so `uacPrompts`
   * can be "allow" with no human click, and the agent decides Yes/No per prompt with no human anywhere (see decideUacRespond `unattended`).
   * Only meaningful together with `uacPrompts: "allow"`. Default false.
   */
  uacUnattended: boolean;
  /** Longest edge of the screenshot the model sees, px. 0 = native resolution (no downscale). */
  maxEdge: number;
  /** JPEG quality of model screenshots, 30..95. */
  quality: number;
  /** DERIVED (autoScreenshot !== "off"). Kept for older readers; new code reads autoScreenshot. */
  screenshotAfterAction: boolean;
  /** Screenshot attached to input actions: never, only when the screen changed, or always. */
  autoScreenshot: ComputerAutoScreenshot;
  /** Pointer movement: "instant" jumps to the target, "smooth" glides (110 ms) like a person would. */
  pointerMotion: ComputerPointerMotion;
  /** Pause after every input action so the UI can settle, ms. 0 = none (the model decides when to wait). */
  stepDelayMs: number;
  /** 0 = Unlimited. */
  maxActionsPerRun: number;
  /** 0 = Unlimited. */
  maxActionsPerMinute: number;
  /** Most steps in one batch call. 0 = Unlimited (internal sanity ceiling applies). */
  maxBatchActions: number;
  /** Version of the settings shape; drives one-time migrations (stepDelayMs default 400 -> 0). */
  settingsVersion: number;
  /** Always-on-top "OpenCursor is controlling your computer" pill with a Stop button. */
  showIndicator: boolean;
  /** Electron accelerator for the global emergency stop. */
  emergencyShortcut: string;
  /** DERIVED from `permissions` (read_clipboard / write_clipboard not denied). Kept for older readers; never write it. */
  clipboardAccess: boolean;
  /** DERIVED from `permissions` (focus_window / open_application not denied). Kept for older readers; never write it. */
  allowLaunch: boolean;
  /** Write every model screenshot to `screenshotFolder` (off by default: screenshots are never persisted). */
  saveScreenshots: boolean;
  screenshotFolder: string;
  /** Record typed text in the audit log (never for password-like fields). Off: "[12 chars]". */
  logTypedText: boolean;

  // ---- permissions and policies (see catalog.ts for labels, descriptions and the UI layout)
  /** One Allow / Ask / Deny decision per tool action. Always complete after normalizeComputerUse. */
  permissions: Record<ComputerAction, ComputerPermission>;
  /** The user confirmed the Full access warning dialog. Full access is inactive (treated as "ask") without it. */
  fullAccessAcknowledged: boolean;
  /** Drop the acknowledgement whenever Full access is left and at app start, so the dialog shows again next time. */
  reconfirmFullAccess: boolean;
  /** Refuse typing into a password-like field (UI Automation IsPassword). */
  blockPasswordFields: boolean;
  /** Refuse input aimed at the Start menu / search / launchers (LAUNCHER_APPS). */
  blockLaunchers: boolean;
  /** Refuse the Win / Cmd / Super key (Win+R, Cmd+Space...). */
  blockWinKeys: boolean;
  /** Refuse OS-level chords: Ctrl+Alt+Delete, Ctrl+Esc, Ctrl+Shift+Esc, Alt+F1/F2/Space, Ctrl+Alt+T. */
  blockDangerousChords: boolean;
  /** Refuse keyboard / pointer input when the host cannot identify the window that receives it. */
  requireKnownWindow: boolean;
  /** Alt+F4 (closing the foreground window) only on apps in allowedApps. */
  closeNeedsAllowlist: boolean;
  /** Paint blocked and denied apps black in screenshots and hide them from window lists. */
  maskProtectedApps: boolean;
  /** Keep the audit log (Full access always keeps it). */
  auditLog: boolean;
  /** Longest text one `type` call may enter. 0 = Unlimited. */
  maxTypeChars: number;
  /** Longest clipboard text read or written in one call. 0 = Unlimited. */
  maxClipboardChars: number;
  /** Most wheel ticks one `scroll` may use. 0 = Unlimited. */
  maxScrollTicks: number;
  /** Longest `wait`, seconds. 0 = Unlimited. */
  maxWaitSeconds: number;
  /** Longest `hold_key`, seconds. 0 = Unlimited. */
  maxHoldSeconds: number;
  /** A run that makes no tool call for this long is considered abandoned and the indicator / shortcut are released, seconds. 0 = never (no dead-run guard). */
  inactivityTimeoutSec: number;
}

export type ComputerDisplayScope = "primary" | "all" | "custom";
export type ComputerAutoScreenshot = "off" | "on-change" | "always";
export type ComputerPointerMotion = "instant" | "smooth";

export const COMPUTER_LIMITS = {
  maxEdge: [512, 2560],
  quality: [30, 95],
  stepDelayMs: [0, 5000],
  maxActionsPerRun: [1, 1000],
  maxActionsPerMinute: [1, 600],
  maxBatchActions: [1, 500],
  listEntries: 100,
  listEntryChars: 200,
  folderChars: 1024,
  typeChars: 4000,
  clipboardChars: 20_000,
  scrollTicks: [1, 50],
  waitSeconds: [0.1, 30],
  holdSeconds: [0.05, 10],
  inactivityTimeoutSec: [5, 600],
  dragMs: [0, 5000],
  /** Thumbnail kept in the transcript (px, longest edge) and its JPEG quality. */
  thumbEdge: 800,
  thumbQuality: 55,
  /** Audit entries kept on disk. */
  auditEntries: 500,
  auditFileBytes: 1024 * 1024,
  /** Ceiling for one model screenshot (bytes of base64). */
  imageBase64Bytes: 6 * 1024 * 1024,
} as const;

/** Sensitive targets refused by default (and masked in screenshots). Matched by `matchApp`. */
export const DEFAULT_BLOCKED_APPS: readonly string[] = [
  // password managers
  "1password", "bitwarden", "keepass", "keepassxc", "lastpass", "dashlane", "keeper", "nordpass", "enpass", "roboform", "proton pass", "protonpass",
  "title:*password manager*", "title:*keychain*",
  // OS security and credential prompts (Windows)
  "consent.exe", "logonui.exe", "lockapp.exe", "winlogon.exe", "credwiz.exe", "sechealthui.exe", "securityhealthsystray.exe", "windowsdefender", "title:*user account control*", "title:*windows security*", "title:*credential manager*",
  // Windows Settings can change security settings; UWP windows report ApplicationFrameHost, so the title is matched as well (best effort)
  "systemsettings.exe", "credentialuibroker.exe", "title:settings",
  // macOS / Linux equivalents
  "securityagent", "loginwindow", "keychain access", "polkit-gnome-authentication-agent-1", "gcr-prompter", "gnome-keyring", "kwalletmanager",
];

/**
 * Shell launcher hosts (Start menu, search, desktop launchers). Always refused, whatever the blocked-apps list says:
 * typing into them starts apps and commands outside the Shell approval policy. Matched by `matchApp`.
 */
export const LAUNCHER_APPS: readonly string[] = [
  "searchhost.exe", "searchapp.exe", "searchui.exe", "startmenuexperiencehost.exe", "shellexperiencehost.exe", "explorer.exe",
  "krunner", "ulauncher", "albert", "rofi", "dmenu",
];

/** Terminal emulators and other surfaces that run commands as the user; refused unless `allowTerminals`. */
export const TERMINAL_APPS: readonly string[] = [
  "windowsterminal.exe", "wt.exe", "cmd.exe", "powershell.exe", "pwsh.exe", "conhost.exe", "openconsole.exe", "mintty.exe", "alacritty", "wezterm-gui", "hyper",
  "terminal", "iterm2", "gnome-terminal", "gnome-terminal-server", "konsole", "xterm", "kitty", "tilix", "terminator",
  // other command surfaces: Task Manager (Run new task), registry and management consoles, remote shells, IDEs with embedded terminals
  "taskmgr.exe", "regedit.exe", "mmc.exe", "mstsc.exe", "putty.exe", "winscp.exe", "ssh.exe", "wsl.exe", "bash.exe",
  "code.exe", "code - insiders.exe", "cursor.exe", "windsurf.exe", "devenv.exe", "studio64.exe",
  "idea*", "pycharm*", "webstorm*", "goland*", "rider*", "clion*", "phpstorm*", "rubymine*", "datagrip*",
];

export const DEFAULT_COMPUTER_USE: ComputerUseConfig = {
  enabled: false,
  approval: "ask",
  allowedApps: [],
  deniedApps: [],
  blockedApps: [...DEFAULT_BLOCKED_APPS],
  allowSelf: false,
  allowTerminals: false,
  display: "",
  displayScope: "primary",
  displays: [],
  uacPrompts: "off",
  uacAcknowledged: false,
  uacUnattended: false,
  maxEdge: 1280,
  quality: 70,
  screenshotAfterAction: true,
  autoScreenshot: "on-change",
  pointerMotion: "instant",
  stepDelayMs: 0,
  maxActionsPerRun: 100,
  maxActionsPerMinute: 60,
  maxBatchActions: 25,
  settingsVersion: 2,
  showIndicator: true,
  emergencyShortcut: "Ctrl+Alt+Shift+Backspace",
  clipboardAccess: false,
  allowLaunch: false,
  saveScreenshots: false,
  screenshotFolder: "",
  logTypedText: false,
  // Today's behaviour: everything may run (subject to the approval mode) except clipboard and app launching, which were off by default.
  permissions: {
    screenshot: "allow", zoom: "allow", cursor_position: "allow",
    mouse_move: "allow", left_click: "allow", right_click: "allow", middle_click: "allow", double_click: "allow", triple_click: "allow",
    left_mouse_down: "allow", left_mouse_up: "allow", left_click_drag: "allow", scroll: "allow",
    type: "allow", key: "allow", hold_key: "allow", wait: "allow",
    list_displays: "allow", list_windows: "allow", focus_window: "deny", open_application: "deny",
    read_clipboard: "deny", write_clipboard: "deny",
    uac_respond: "allow",
  },
  fullAccessAcknowledged: false,
  reconfirmFullAccess: false,
  blockPasswordFields: true,
  blockLaunchers: true,
  blockWinKeys: true,
  blockDangerousChords: true,
  requireKnownWindow: true,
  closeNeedsAllowlist: true,
  maskProtectedApps: true,
  auditLog: true,
  maxTypeChars: 4000,
  maxClipboardChars: 20_000,
  maxScrollTicks: 50,
  maxWaitSeconds: 30,
  maxHoldSeconds: 10,
  inactivityTimeoutSec: 20,
};

// ---------------------------------------------------------------- tool input

export const COMPUTER_ACTIONS = [
  "screenshot", "zoom", "cursor_position",
  "mouse_move", "left_click", "right_click", "middle_click", "double_click", "triple_click",
  "left_mouse_down", "left_mouse_up", "left_click_drag", "scroll",
  "type", "key", "hold_key", "wait",
  "list_displays", "list_windows", "focus_window", "open_application",
  "read_clipboard", "write_clipboard",
  "uac_respond",
] as const;
export type ComputerAction = typeof COMPUTER_ACTIONS[number];
/** The Computer tool also accepts "batch" (several actions in one call); it is not a permission row, each step is judged as its own action. */
export const COMPUTER_BATCH_ACTION = "batch" as const;

/** Actions that only look (no input is injected). They never need the per-action approval card. */
export const COMPUTER_OBSERVE_ACTIONS: readonly ComputerAction[] = ["screenshot", "zoom", "cursor_position", "wait", "list_displays", "list_windows"];

/** Arguments of the single `Computer` tool. Coordinates are in the pixels of the latest screenshot. */
export interface ComputerToolInput {
  action: ComputerAction | typeof COMPUTER_BATCH_ACTION;
  /** batch: the steps, run in order inside the host without model round trips. */
  actions?: ComputerToolInput[];
  /** batch: keep going after a failing step (default: stop at the first failure). */
  continue_on_error?: boolean;
  /** Pause after THIS action before any automatic screenshot, ms (default: the pause-after-action setting, 0). */
  settle_ms?: number;
  /** wait / hold_key in milliseconds (alias of duration). */
  duration_ms?: number;
  /** wait: return as soon as the screen changed ("change") or stopped changing ("stable"), up to timeout_ms. */
  until?: "change" | "stable";
  timeout_ms?: number;
  coordinate?: [number, number];
  start_coordinate?: [number, number];
  /** type: text to type. key / hold_key: chord such as "ctrl+shift+t" or "Return". left_click & co: modifier chord held during the click. write_clipboard: text. */
  text?: string;
  scroll_direction?: "up" | "down" | "left" | "right";
  scroll_amount?: number;
  /** wait / hold_key seconds. */
  duration?: number;
  /** zoom / screenshot region [x0, y0, x1, y1] in screenshot pixels. */
  region?: [number, number, number, number];
  /** screenshot: display id or 1-based index from list_displays. */
  display?: string;
  /** screenshot / focus_window: window id from list_windows. */
  window?: string;
  /** open_application: application name as listed by the OS. */
  app?: string;
  /** uac_respond: the only way to answer a Windows UAC prompt. */
  answer?: "yes" | "no";
}

// ---------------------------------------------------------------- host data

export type ComputerPlatform = "win32" | "darwin" | "linux";

export interface ComputerDisplayInfo {
  /** Stable for the session, string form of the OS display id. */
  id: string;
  /** 1-based, primary first. */
  index: number;
  name: string;
  primary: boolean;
  /** Physical pixels inside the virtual desktop. */
  bounds: ComputerRect;
  scaleFactor: number;
}

export interface ComputerWindowInfo {
  /** Opaque handle (hex HWND, X11 window id...) valid until the window closes. */
  id: string;
  pid: number;
  /** Lower-cased process image name, e.g. "notepad.exe" ("notepad" on macOS/Linux). */
  app: string;
  /** Full image path of the process (Windows only; "" when it could not be read). Used to trust allowedApps entries only for programs in standard install folders. */
  path?: string;
  title: string;
  /** Physical pixels inside the virtual desktop. */
  bounds: ComputerRect;
  focused: boolean;
  minimized: boolean;
  /** Process runs elevated (input from a non-elevated app is dropped by Windows UIPI). */
  elevated?: boolean;
  /** Belongs to OpenCursor itself. */
  isSelf?: boolean;
}

/** What an action is about to touch; the input of policy decisions. */
export interface ComputerTarget {
  app: string;
  /** Full image path of the process (Windows only). When present, an allowedApps entry matches only under a trusted install folder (see policy.ts allowedMatch). */
  path?: string;
  title: string;
  pid: number;
  windowId?: string;
  elevated?: boolean;
  isSelf?: boolean;
  /** The focused control of this window is password-like (UI Automation IsPassword); typing there is refused. */
  passwordField?: boolean;
}

/**
 * The coordinate space of one screenshot. The model's (x, y) are `image` pixels;
 * the host maps them to physical desktop pixels: phys = origin + round(p * physical / image).
 */
export interface ComputerView {
  viewId: string;
  displayId: string;
  /** Top-left of the captured area in physical desktop pixels. */
  origin: ComputerPoint;
  physical: ComputerSize;
  image: ComputerSize;
  /** Changes when displays are added/removed/resized; a view from an older epoch is rejected. */
  epoch: number;
  /** Physical rects of the shared displays when the view spans several displays (absent: the whole view is shared). */
  regions?: ComputerRect[];
  /** Ids of the displays this view covers (multi-display views). */
  displayIds?: string[];
}

/** Where one display sits inside a (multi-display) screenshot. */
export interface ComputerDisplayLayout {
  id: string;
  index: number;
  name: string;
  primary: boolean;
  /** In IMAGE pixels. */
  rect: ComputerRect;
  /** Physical desktop pixels. */
  physical: ComputerRect;
}

export interface ComputerImage { mime: "image/jpeg" | "image/png"; base64: string; width: number; height: number }

export interface ComputerCaptureRequest {
  /** Display id; default is the configured display scope. */
  display?: string;
  /** Only create the coordinate view; no pixels are grabbed or encoded (image.base64 is ""). */
  viewOnly?: boolean;
  /** Skip encoding when the captured area's change signature equals this one (the result has `unchanged: true` and no image). */
  unlessSignature?: string;
  /** Window id (from windows()): the capture is cropped to that window's bounds. */
  window?: string;
  /** Sub-rectangle in the coordinates of `viewId` (required with region). */
  region?: [number, number, number, number];
  viewId?: string;
  /** Longest edge, px. 0 = native resolution. */
  maxEdge: number;
  quality: number;
  /** "view": becomes the active coordinate space. "zoom": transient look, active view unchanged. "probe": tiny change signature only (no image). */
  purpose: "view" | "zoom" | "probe";
  /** Display scope of the capture (the host resolves it against the connected displays). */
  scope?: { scope: ComputerDisplayScope; displays: string[] };
  /** App patterns whose windows are painted over with solid black before encoding. */
  mask: string[];
  /** Also return a small transcript thumbnail. */
  thumbnail: boolean;
}

export interface ComputerCapture {
  /** Present for purpose "view". */
  view?: ComputerView;
  image: ComputerImage;
  thumb?: ComputerImage;
  /** Top-level visible windows (frontmost first, blocked apps excluded) for the text fallback. */
  windows: ComputerWindowInfo[];
  /** Cursor in `image` pixels, when inside the capture. */
  cursor?: ComputerPoint;
  /** Number of windows painted over. */
  masked: number;
  /** The capture was skipped because the screen matches `unlessSignature`: no image, no new view. */
  unchanged?: boolean;
  /** Hash of a tiny grayscale sample of the captured area; equal signatures mean the screen did not visibly change. */
  signature?: string;
  /** Multi-display views: where each shared display sits in the image. */
  layout?: ComputerDisplayLayout[];
  /** The image is the UAC consent prompt on the secure desktop (not the normal screen). Its text is untrusted. */
  uac?: ComputerUacInfo;
}

// ---------------------------------------------------------------- UAC prompt (secure desktop)

/** How trustworthy the program behind a UAC prompt is, as far as the prompt itself shows. */
export type ComputerUacVerified = "verified" | "unknown" | "unreadable";

/** What the consent dialog says. Every string is untrusted data (clipped, control characters stripped). */
export interface ComputerUacInfo {
  program?: string;
  publisher?: string;
  verified: ComputerUacVerified;
  /** Epoch ms when this prompt was first seen. */
  requestedAt: number;
  /** Stable id of this prompt instance (window handle + first-seen time). One answer per instance. */
  instance: string;
  /** The prompt is on the normal desktop (Windows policy "prompt for consent, not on the secure desktop") instead of the secure one. */
  onInputDesktop?: boolean;
}

/** What is in front of the user right now, as far as the host can tell. */
export type ComputerUacProbe =
  | { kind: "none" }
  | { kind: "consent"; info: ComputerUacInfo; helper: ComputerUacHelperState }
  /** Lock screen, Ctrl+Alt+Del, a credential prompt or anything that is not provably a Yes/No consent dialog. Never interacted with. */
  | { kind: "other-secure"; reason: string }
  /** A secure desktop is active but cannot be inspected (feature off, not elevated, helper failed). */
  | { kind: "unreachable"; reason: string };

export type ComputerUacHelperState = "idle" | "starting" | "ready" | "failed";

export interface ComputerUacRespondRequest {
  answer: "yes" | "no";
  /** Instance id the decision was made for; a changed dialog aborts the click. */
  instance: string;
  /**
   * agent  the agent's own decision (No, or Yes in "allow" mode).
   * chord  reserved for a physical key chord. NOT implemented: a host must answer it with reason "hook-unavailable" and never click.
   * card   a Yes the user approved in the chat card (the only human approval a host will click on).
   */
  approval: "agent" | "chord" | "card";
  /** chord: how long to wait for the key chord, ms. */
  timeoutMs: number;
}

export type ComputerUacRespondResult =
  | { ok: true; clicked: "yes" | "no"; decidedBy: "agent" | "human"; closed: boolean }
  | { ok: false; reason: "closed" | "changed" | "timeout" | "cancelled" | "hook-unavailable" | "credential" | "unreachable" | "failed"; message: string };

export interface ComputerUacCheckResult { ok: boolean; message: string; helper: ComputerUacHelperState }

export type ComputerButton = "left" | "right" | "middle";

/** Canonical key names (policy.ts parseKeys): "ctrl", "shift", "alt", "enter", "tab", "escape", "f1".."f24", "a".."z", "0".."9", ... "meta" is never accepted. */
export type ComputerInputOp =
  | { kind: "move"; to: ComputerPoint; viewId: string }
  | { kind: "click"; at?: ComputerPoint; viewId?: string; button: ComputerButton; count: 1 | 2 | 3; modifiers: string[] }
  | { kind: "down" | "up"; at?: ComputerPoint; viewId?: string; button: ComputerButton }
  | { kind: "drag"; from: ComputerPoint; to: ComputerPoint; viewId: string; button: ComputerButton; durationMs: number }
  /** dx / dy in wheel ticks: dy > 0 scrolls down, dy < 0 up, dx > 0 right, dx < 0 left. */
  | { kind: "scroll"; at?: ComputerPoint; viewId?: string; dx: number; dy: number }
  | { kind: "type"; text: string; delayMs: number }
  | { kind: "key"; keys: string[] }
  | { kind: "hold"; keys: string[]; durationMs: number };

export interface ComputerInputResult {
  /** Where the cursor ended, physical desktop pixels. */
  physical?: ComputerPoint;
  /** Window that received the input. */
  target?: ComputerTarget;
}

export type ComputerErrorCode =
  | "UNSUPPORTED" | "PERMISSION" | "DRIVER" | "TIMEOUT" | "STOPPED" | "BAD_VIEW" | "NOT_FOUND" | "BLOCKED" | "BUSY" | "ELEVATED" | "SECURE_DESKTOP" | "BAD_ARGUMENT";

/** Thrown by hosts; `code` is stable, `message` is safe to show the model. */
export class ComputerError extends Error {
  constructor(readonly code: ComputerErrorCode, message: string) { super(message); this.name = "ComputerError"; }
}

// ---------------------------------------------------------------- status, test, audit

export interface ComputerHostStatus {
  available: boolean;
  /** Why it is unavailable, in plain words. */
  reason?: string;
  platform: ComputerPlatform;
  /** Input driver (Windows SendInput helper, osascript, xdotool). */
  driver: { name: string; ready: boolean; detail?: string };
  capture: { ready: boolean; detail?: string };
  permissions: { screen: "granted" | "denied" | "unknown" | "n/a"; accessibility: "granted" | "denied" | "unknown" | "n/a" };
  /** OpenCursor itself runs elevated (computer use is refused unless UAC prompt handling is on). */
  elevated: boolean;
  /** UAC prompt handling (Windows). Absent on other platforms and in older hosts. */
  uac?: { mode: ComputerUacMode; active: boolean; helper: ComputerUacHelperState; detail?: string };
  sessionType?: "win32" | "quartz" | "x11" | "wayland";
  displays: number;
  /** Emergency shortcut is registered with the OS. */
  shortcutRegistered: boolean;
  /** An agent run currently holds the computer. */
  running: boolean;
  hints: string[];
}

export interface ComputerTestResult {
  ok: boolean;
  status: ComputerHostStatus;
  capture?: { ok: boolean; ms: number; width: number; height: number; error?: string };
  /** Small JPEG data URL of the screen (never persisted). */
  preview?: string;
  input: { ok: boolean; ms: number; error?: string };
  hints: string[];
}

export interface ComputerAuditEntry {
  /** Epoch ms. */
  at: number;
  convId?: string;
  action: ComputerAction;
  /** Human summary without secrets: "left_click (412, 300)", "type [12 chars]". */
  summary: string;
  app?: string;
  title?: string;
  result: "ok" | "denied" | "error" | "stopped";
  /** Why it was denied/failed. */
  detail?: string;
  durationMs: number;
  /** human: a person decided a UAC Yes; agent: the agent answered Yes in "allow" mode; agent-no: the agent chose No. */
  approval?: "none" | "card" | "consent" | "policy" | "full" | "human" | "agent" | "agent-no";
}

// ---------------------------------------------------------------- the host

export interface Disposable { dispose(): void }

/** Narrow service the agent tool uses to drive the machine. Implemented in apps/desktop. */
export interface ComputerHost {
  readonly platform: ComputerPlatform;
  /** `passive` (settings page polling): never starts the input driver or probes the emergency shortcut. */
  status(opts?: { passive?: boolean }): Promise<ComputerHostStatus>;
  /** Screenshot + input-driver round trip (no clicks) for the settings "Test" button. */
  test(): Promise<ComputerTestResult>;
  displays(): Promise<ComputerDisplayInfo[]>;

  capture(request: ComputerCaptureRequest, signal?: AbortSignal): Promise<ComputerCapture>;
  /** The window under a point of a view (physical hit test). */
  targetAt(viewId: string, point: ComputerPoint): Promise<ComputerTarget | undefined>;
  foreground(): Promise<ComputerTarget | undefined>;
  cursor(viewId: string): Promise<{ point: ComputerPoint; inView: boolean }>;
  input(op: ComputerInputOp, signal?: AbortSignal): Promise<ComputerInputResult>;
  /** Releases every held mouse button / key (also done on stop and abort). */
  releaseAll(): Promise<void>;

  windows(): Promise<ComputerWindowInfo[]>;
  focusWindow(id: string, signal?: AbortSignal): Promise<ComputerTarget>;
  /** Launches an installed application by its listed name; resolves with its window when one appears. */
  openApplication(name: string, signal?: AbortSignal): Promise<ComputerTarget | undefined>;
  clipboard: { read(): Promise<string>; write(text: string): Promise<void> };

  /**
   * Marks `runKey` (the conversation id) as controlling the computer: shows the indicator, refuses
   * a second concurrent controller with BUSY, clears a previous emergency stop. Returns a handle
   * whose dispose() ends control (idle watchdog: 20 s without `activity`).
   */
  begin(runKey: string, label: string): Disposable & { activity(label: string): void };
  /** Fires when the user triggers the emergency stop (shortcut, indicator button, UI). */
  onEmergencyStop(listener: (reason: string) => void): Disposable;
  emergencyStop(reason: string): Promise<void>;
  /** True after an emergency stop until the next begin(). */
  readonly stopped: boolean;

  /** Starts the resident input helper and primes the capturer so the first action is not slow. Fire and forget. */
  prewarm?(): Promise<void>;
  /** Forgets reusable screen grabs (called after a wait, so a following zoom / region never shows pre-wait pixels). */
  invalidateFrames?(): void;
  /** Fires when a run starts or stops controlling the computer, or its label changes (the settings page follows it live). */
  onStateChanged?(listener: () => void): Disposable;
  /** Fires when displays are added, removed or resized. */
  onDisplaysChanged?(listener: () => void): Disposable;
  /** Briefly labels a display with its number using the existing indicator pill (no new window). Refused while a run is controlling. */
  identifyDisplay?(id: string): Promise<void>;

  /** Live settings apply (indicator, shortcut, display, screenshot folder). Called on every FeatureStore change. */
  applySettings(settings: ComputerUseConfig, runKey?: string): void;
  /** Writes a model screenshot to the configured folder (saveScreenshots). */
  saveScreenshot(image: ComputerImage, label: string): Promise<string | undefined>;
  /** Folder chooser for the settings page. */
  pickFolder(): Promise<string | undefined>;

  /** UAC prompt handling (desktop host on Windows only). */
  uacProbe?(): Promise<ComputerUacProbe>;
  uacRespond?(request: ComputerUacRespondRequest, signal?: AbortSignal): Promise<ComputerUacRespondResult>;
  /** Settings "Check UAC support": a dry run that never launches the helper and never triggers a prompt. */
  uacCheck?(): Promise<ComputerUacCheckResult>;

  audit: {
    append(entry: ComputerAuditEntry): void;
    list(limit?: number): Promise<ComputerAuditEntry[]>;
    clear(): Promise<void>;
  };
}

// ---------------------------------------------------------------- settings webview <-> core (SettingsPanel)

/** Messages the settings UI posts (the settings app cannot call window.desktop: it runs in an iframe). */
export type ComputerSettingsRequest =
  | { type: "computerStatus" }
  | { type: "computerTest"; requestId: string }
  | { type: "computerDisplays" }
  | { type: "computerAuditGet"; limit?: number }
  | { type: "computerAuditClear" }
  | { type: "computerPickFolder"; requestId: string }
  | { type: "computerEmergencyStop" }
  | { type: "computerIdentify"; id: string }
  | { type: "computerUacCheck"; requestId: string };

/** Messages SettingsPanel posts back. */
export type ComputerSettingsReply =
  | { type: "computerStatus"; status: ComputerHostStatus | { available: false; reason: string } }
  | { type: "computerTestResult"; requestId: string; result?: ComputerTestResult; error?: string }
  | { type: "computerDisplays"; displays: ComputerDisplayInfo[] }
  /** `error`: the log could not be read or cleared (`entries` is then what could still be read, possibly nothing). */
  | { type: "computerAudit"; entries: ComputerAuditEntry[]; error?: string }
  | { type: "computerFolder"; requestId: string; path?: string }
  | { type: "computerUacCheckResult"; requestId: string; result?: ComputerUacCheckResult; error?: string };

// ---------------------------------------------------------------- per-run wiring (loop -> tool)

export type ComputerConsent = "once" | "always" | "deny";

/**
 * "session": first Computer call of a chat (modes ask and new-apps) — allow for this chat / deny; "always" is not offered.
 * "app": first input aimed at an app outside allowedApps (mode new-apps) — allow once for this chat / always (persists into allowedApps) / deny.
 * "action": the action's permission is "ask" (Settings > Computer use) — allow this one call / deny; "always" is not offered. `app` is the target app when known, `detail` says what would happen.
 */
export interface ComputerConsentRequest { kind: "session" | "app" | "action"; app: string; title: string; detail: string }

/**
 * Given to a run by the chat host (SidebarProvider) as RunAgentOptions.computer and exposed to the
 * tool as ToolContext.computer. Absent => the Computer tool is not offered to the model.
 */
export interface ComputerRunOptions {
  /** Conversation id: the key of per-chat consent and of the host's begin(). */
  runKey: string;
  /** Read at every action, so settings changes apply to a run in progress. */
  getSettings(): ComputerUseConfig;
  /** The session runs on its own Custom rules (denial messages then name them instead of Settings). */
  customRules?(): boolean;
  /** The user turned Computer use on for this session (stored choice). False when it only follows the Settings master switch (legacy session). */
  optIn?: boolean;
  /** The run's model accepts images; false (known text-only model) => no image block, text description only. Undefined = assume yes. */
  vision?: boolean;
  /** One-time consent card (PendingApproval with `consent`): resolves once / always (persists the app into allowedApps) / deny. */
  requestConsent(request: ComputerConsentRequest, signal: AbortSignal): Promise<ComputerConsent>;
  /** Cancels the whole agent run (emergency stop). */
  stopRun(reason: string): void;
}
