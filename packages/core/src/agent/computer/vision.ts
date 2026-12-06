/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Whether a model is KNOWN to read images. Computer-use screenshots are image tool results; a model the
// capability table lists as text-only gets the text description instead. Unlisted models are assumed capable
// (undefined) because the table is a best-effort catalog, not an allowlist.
import { MODEL_CAPABILITIES, getCapabilitiesForModel } from "../oauth/protocols/providers/capabilities";

export function modelVision(modelId: string): boolean | undefined {
  const id = String(modelId ?? "").trim();
  if (!id) return undefined;
  const base = id.includes("/") ? id.split("/").pop()! : id;
  if (!(base in MODEL_CAPABILITIES) && !(id in MODEL_CAPABILITIES)) return undefined;
  return getCapabilitiesForModel(null, id).vision === true;
}
