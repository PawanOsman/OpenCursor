/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Transcript thumbnails of a Computer tool call: a collapsible strip of the screenshots the action
// produced, each opening the shared ImagePreview (zoom). Newest screenshot of the chat is expanded,
// older ones start collapsed.
import * as React from "react";
import type { ToolShot } from "@opencursor/core/shared/turns";
import { AnimatedDisclosure } from "../../shared/AnimatedDisclosure";
import { ImagePreview } from "../../shared/ImagePreview";
import { Icon } from "../../shared/icons";
import type { AssistantBlock, ToolBlock } from "../types";

/** Call id of the newest Computer call that has screenshots; undefined (no provider) means "expanded". */
export const LatestComputerCall = React.createContext<string | undefined>(undefined);

const SAFE_IMAGE = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

/** Persisted shots come from disk: keep only well-formed image data URLs. */
export function validShots(shots: readonly ToolShot[] | undefined): ToolShot[] {
  if (!Array.isArray(shots)) return [];
  return shots.filter((shot) => !!shot && typeof shot.dataUrl === "string" && SAFE_IMAGE.test(shot.dataUrl));
}

/** Scans the transcript from the end for the newest Computer call that carries screenshots. */
export function latestComputerCallId(turns: readonly { role: string; blocks?: readonly AssistantBlock[] }[]): string | undefined {
  for (let t = turns.length - 1; t >= 0; t--) {
    const blocks = turns[t].blocks;
    if (turns[t].role !== "assistant" || !blocks) continue;
    for (let b = blocks.length - 1; b >= 0; b--) {
      const block = blocks[b];
      if (block.kind === "tool" && block.name === "Computer" && block.shots?.length) return block.callId;
    }
  }
  return undefined;
}

export function ComputerShots({ block }: { block: ToolBlock }) {
  const shots = React.useMemo(() => validShots(block.shots), [block.shots]);
  const latest = React.useContext(LatestComputerCall);
  const isLatest = latest === undefined || latest === block.callId;
  const [open, setOpen] = React.useState(isLatest);
  const manual = React.useRef(false);
  React.useEffect(() => { if (!manual.current) setOpen(isLatest); }, [isLatest]);
  const [active, setActive] = React.useState<string | null>(null);
  const previewImages = React.useMemo(
    () => shots.map((shot, index) => ({ id: `${block.callId}:${index}`, name: shot.label || "Screenshot", data: shot.dataUrl })),
    [shots, block.callId],
  );
  if (shots.length === 0) return null;
  const toggle = () => { manual.current = true; setOpen((value) => !value); };
  const summary = shots.length === 1 ? (shots[0].label || "Screenshot") : `${shots.length} screenshots`;
  return (
    <div className="computer-shots">
      <button type="button" className="computer-shots-head" aria-expanded={open} onClick={toggle}>
        <span className={"tchev" + (open ? " open" : "")}><Icon name="chevD" size={12} /></span>
        <Icon name="image" size={12} />
        <span className="computer-shots-title">{summary}</span>
      </button>
      <AnimatedDisclosure open={open}>
        <div className="computer-shots-strip">
          {shots.map((shot, index) => {
            const label = shot.label || "Screenshot";
            return (
              <button
                key={index}
                type="button"
                className="computer-shot"
                aria-label={`Enlarge screenshot: ${label}`}
                title="Click to enlarge"
                onClick={() => setActive(`${block.callId}:${index}`)}
              >
                <span className="computer-shot-frame" style={shot.width > 0 && shot.height > 0 ? { aspectRatio: `${shot.width} / ${shot.height}` } : undefined}>
                  <img src={shot.dataUrl} alt={label} loading="lazy" decoding="async" draggable={false} />
                </span>
                <span className="computer-shot-caption">{label}</span>
              </button>
            );
          })}
        </div>
      </AnimatedDisclosure>
      <ImagePreview images={previewImages} activeId={active} onClose={() => setActive(null)} />
    </div>
  );
}
