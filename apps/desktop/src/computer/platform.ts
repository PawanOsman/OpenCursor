/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { ComputerButton, ComputerPoint, ComputerRect, ComputerWindowInfo } from "@opencursor/core/agent/computer/types";

/** Window title of the on-screen "controlling your computer" indicator; it is hidden from window lists. */
export const INDICATOR_TITLE = "OpenCursor is controlling your computer";

export interface DriverState {
  ready: boolean;
  detail?: string;
  /** The helper (and therefore OpenCursor) runs elevated. */
  elevated: boolean;
  dpi?: boolean;
  sessionType: "win32" | "quartz" | "x11" | "wayland";
}

/**
 * The OS layer. Everything is in INPUT space: physical desktop pixels on Windows and X11, points on macOS.
 * Implementations throw ComputerError (UNSUPPORTED when the platform cannot do it).
 */
/** A native (helper-side) screen grab: read-only, scaled and JPEG-encoded in the helper process. Physical desktop pixels. */
export interface NativeCaptureRequest {
  area: ComputerRect;
  /** Rectangles of the area that may be shown; everything else is solid black. Empty: the whole area. */
  keep: ComputerRect[];
  /** Painted black before encoding (protected windows). */
  masks: ComputerRect[];
  out: { width: number; height: number };
  quality: number;
  thumb?: { width: number; height: number; quality: number };
  /** Only compute the change signature. */
  signatureOnly?: boolean;
  /** Return unchanged (no image) when the signature equals this. */
  unlessSignature?: string;
}

export interface NativeCaptureResult {
  signature: string;
  /** Every sampled pixel was black: the grab may be protected content, so the caller should use another capture engine. */
  blank: boolean;
  unchanged?: boolean;
  image?: { base64: string; width: number; height: number };
  thumb?: { base64: string; width: number; height: number };
}

export interface PlatformDriver {
  readonly name: string;
  /** Starts the driver (idempotent) and reports readiness; never throws. */
  start(): Promise<DriverState>;
  cursor(): Promise<ComputerPoint>;
  glide(to: ComputerPoint, ms: number): Promise<void>;
  button(button: ComputerButton, act: "down" | "up" | "click", count?: number): Promise<void>;
  drag(from: ComputerPoint, to: ComputerPoint, button: ComputerButton, ms: number): Promise<void>;
  /** Wheel ticks: positive dy scrolls down, positive dx scrolls right. */
  wheel(dx: number, dy: number): Promise<void>;
  type(text: string, delayMs: number): Promise<void>;
  /** Canonical key names (keys.ts). */
  keys(act: "press" | "down" | "up", keys: string[]): Promise<void>;
  releaseAll(): Promise<void>;
  /** Out-of-band: interrupts a long operation in flight. The abort is a latch: input stays refused until reset(). */
  abort(): void;
  /** Clears the abort latch when a new control session starts. */
  reset?(): Promise<void>;
  windows(): Promise<ComputerWindowInfo[]>;
  windowAt(point: ComputerPoint): Promise<ComputerWindowInfo | undefined>;
  foreground(): Promise<ComputerWindowInfo | undefined>;
  focus(id: string): Promise<boolean>;
  /** Resolves a typed application name to the installed application's exact name without launching it (throws NOT_FOUND / ambiguity). */
  resolveApp?(name: string): Promise<string>;
  /** Launches an installed app by listed name; returns the resolved name. */
  launch(name: string): Promise<string>;
  focusedPassword(): Promise<boolean>;
  /** Optional fast screen capture done inside the driver (Windows helper). Absent: the host uses the Electron capturer. */
  capture?(request: NativeCaptureRequest): Promise<NativeCaptureResult>;
  secureDesktop(): Promise<boolean>;
  dispose(): Promise<void>;
}
