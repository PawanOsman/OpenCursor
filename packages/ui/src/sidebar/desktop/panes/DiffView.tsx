/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Unified diff body of one file (the Changes pane supplies the header).
import * as React from "react";
import { gutterDigits, parseDiff, type DiffFile } from "./diffParse";

const MARK = { context: " ", add: "+", del: "−", note: "" } as const;

export const DiffView = React.memo(function DiffView({ diff, wrap }: { diff: string; wrap: boolean }) {
  const files = React.useMemo(() => parseDiff(diff), [diff]);
  if (files.length === 0) return <div className="dk-diff-note">No textual changes.</div>;
  return <>{files.map((file, index) => <DiffFileBody key={index} file={file} wrap={wrap} showName={files.length > 1} />)}</>;
});

function DiffFileBody({ file, wrap, showName }: { file: DiffFile; wrap: boolean; showName: boolean }) {
  const digits = gutterDigits(file);
  return (
    <div className="dk-diff" data-wrap={wrap || undefined} style={{ "--dk-gutter": `${digits}ch` } as React.CSSProperties}>
      {showName && <div className="dk-diff-name">{file.oldPath && file.oldPath !== file.path ? `${file.oldPath} → ${file.path}` : file.path}</div>}
      {file.binary && <div className="dk-diff-note">Binary file not shown.</div>}
      {!file.binary && file.hunks.length === 0 && <div className="dk-diff-note">{file.status === "renamed" ? "Renamed without changes." : "No textual changes."}</div>}
      {file.hunks.map((hunk, hunkIndex) => (
        <div key={hunkIndex} className="dk-diff-hunk">
          <div className="dk-diff-hunk-head">{hunk.header}</div>
          {hunk.lines.map((line, index) => line.kind === "note"
            ? <div key={index} className="dk-diff-line" data-kind="note"><span className="dk-diff-no" aria-hidden="true" /><span className="dk-diff-no" aria-hidden="true" /><span className="dk-diff-mark" aria-hidden="true" /><span className="dk-diff-text">{line.text}</span></div>
            : (
              <div key={index} className="dk-diff-line" data-kind={line.kind}>
                <span className="dk-diff-no" aria-hidden="true">{line.oldNo ?? ""}</span>
                <span className="dk-diff-no" aria-hidden="true">{line.newNo ?? ""}</span>
                <span className="dk-diff-mark">{MARK[line.kind]}</span>
                <span className="dk-diff-text">{line.text || "​"}</span>
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}
