/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { ComputerImage, ComputerRect, ComputerSize } from "@opencursor/core/agent/computer/types";

/** A decoded screen grab that the host can crop, blank out and encode. Implemented over NativeImage (capture.ts) and by fakes in tests. */
export interface Frame {
  readonly width: number;
  readonly height: number;
  /** Rectangle in this frame's pixels. */
  crop(rect: ComputerRect): Frame;
  /** Solid black over the rectangles (frame pixels). */
  fill(rects: ComputerRect[]): Frame;
  /** `fast`: cheaper resampling for model screenshots (zoom keeps the best quality). */
  encode(size: ComputerSize, quality: number, opts?: { fast?: boolean }): ComputerImage;
  /** Change signature of the pixels (equal signatures = nothing visibly changed). Optional: fakes without pixels omit it. */
  signature?(): string;
  /** True when the grab is entirely black (screen-recording permission missing, locked screen). */
  isBlank(): boolean;
}

export interface ScreenDisplay {
  id: string;
  primary: boolean;
  name: string;
  /** Area in INPUT space (physical desktop pixels on Windows/X11, points on macOS). */
  input: ComputerRect;
  /** The same area in Electron DIPs (where the indicator is placed). */
  dip: ComputerRect;
  scaleFactor: number;
  /** Pixel size of a full grab of this display. */
  capture: ComputerSize;
}

/** Grab size hint: the capture may be produced at (about) this size instead of the full physical size (scale early). */
export interface GrabHint { size: ComputerSize }

export interface ComposePart {
  frame: Frame;
  /** Rectangle of the frame to use, in the frame's pixels. */
  src: ComputerRect;
  /** Where it lands in the composed image, in image pixels. */
  dest: ComputerRect;
}

export interface ScreenEnv {
  displays(): ScreenDisplay[];
  /** Fires when displays are added, removed or resized (views become invalid). */
  onChange(listener: () => void): { dispose(): void };
  grab(display: ScreenDisplay, hint?: GrabHint): Promise<Frame>;
  /** One capture call for several displays (a per-display call would grab every screen once per display). */
  grabMany?(displays: ScreenDisplay[], hints?: Array<GrabHint | undefined>): Promise<Frame[]>;
  /** Builds one image of `size` from parts; everything not covered by a part is solid black. */
  compose?(parts: ComposePart[], size: ComputerSize): Frame;
}
