/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The chevron next to the session title: workflows and conversation actions as submenus.
import * as React from "react";
import { Icon } from "../../../shared/icons";
import { DkMenu } from "../Menu";
import type { SessionMenuModel } from "../menu/menuTypes";
import { moreItems } from "../menu/sessionMenuItems";

export function SessionMoreMenu({ model }: { model: SessionMenuModel }) {
  const [open, setOpen] = React.useState(false);
  const button = React.useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={button} className="dk-icon-btn" title="More" aria-label="More" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <Icon name="chevD" size={14} />
      </button>
      {open && <DkMenu anchor={button} label="More" items={moreItems(model)} minWidth={200} onClose={() => setOpen(false)} />}
    </>
  );
}
