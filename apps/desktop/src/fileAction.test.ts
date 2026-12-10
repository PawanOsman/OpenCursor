/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, clipboard: {}, dialog: {}, shell: {} }));
import { isLaunchable } from "./systemApi";

it("opens documents and media but never programs, scripts or macro files", () => {
  for (const file of ["cv.pdf", "photo.PNG", "clip.mp4", "data.csv", "notes.md", "report.docx"]) expect(isLaunchable(file), file).toBe(false);
  for (const file of ["setup.exe", "run.BAT", "x.ps1", "tool.sh", "app.js", "doc.docm", "link.lnk", "Makefile"]) expect(isLaunchable(file), file).toBe(true);
});
