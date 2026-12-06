/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { DEFAULT_ACCENT, normalizeAccent } from "../../shared/accentColor";

/** One color picker for the whole app. The empty value means the default brand purple. */
export function AccentColorField({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const current = normalizeAccent(value) ?? DEFAULT_ACCENT;
  const [draft, setDraft] = React.useState(current);
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  React.useEffect(() => { setDraft(current); }, [current]);
  React.useEffect(() => () => clearTimeout(timer.current), []);

  // Dragging in the picker fires continuously; save once it settles.
  const commit = (color: string, immediate = false) => {
    clearTimeout(timer.current);
    const save = () => onChange(color === DEFAULT_ACCENT ? "" : color);
    if (immediate) save();
    else timer.current = setTimeout(save, 250);
  };
  const pick = (text: string) => {
    setDraft(text);
    const color = normalizeAccent(text);
    if (color) commit(color);
  };

  return (
    <div className="accent-field">
      <input type="color" className="accent-swatch" aria-label="Accent color" value={normalizeAccent(draft) ?? current} onChange={(event) => pick(event.target.value)} />
      <input type="text" className="accent-hex" aria-label="Accent color hex value" spellCheck={false} maxLength={7} value={draft}
        onChange={(event) => pick(event.target.value)} onBlur={() => setDraft(normalizeAccent(draft) ?? current)} />
      <button type="button" className="btn-ghost sm" disabled={current === DEFAULT_ACCENT} onClick={() => { setDraft(DEFAULT_ACCENT); commit(DEFAULT_ACCENT, true); }}>Reset</button>
    </div>
  );
}
