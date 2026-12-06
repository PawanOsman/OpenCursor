/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { SettingsDialog } from "./SettingsDialog";
import { vscode } from "../../shared/vscode";
import type { InstructionScope } from "../extensibility";
import { randomId } from "../skillUpload";

export const slugPreview = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "").slice(0, 64).replace(/[-_]+$/, "");

type ApplyMode = "always" | "glob" | "manual";

/** In-window dialog for creating a rule or a skill at user (data dir) or project scope. Works without an open folder. */
export function NewInstructionDialog({ kind, workspaceRoot, userContentDir, onClose, post = (message: unknown) => vscode.postMessage(message) }: {
  kind: "rule" | "skill";
  workspaceRoot?: string;
  userContentDir?: string;
  onClose: () => void;
  post?: (message: unknown) => void;
}) {
  const hasFolder = !!workspaceRoot;
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [scope, setScope] = React.useState<InstructionScope>(hasFolder ? "project" : "user");
  const [apply, setApply] = React.useState<ApplyMode>("always");
  const [globs, setGlobs] = React.useState("");
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const slug = slugPreview(name);
  const noun = kind === "rule" ? "rule" : "skill";
  const valid = !!slug && (kind !== "rule" || apply !== "glob" || !!globs.trim()) && (scope === "user" || hasFolder);
  const where = scope === "project" ? `${workspaceRoot ?? ""}/.cursor/${kind === "rule" ? "rules" : "skills"}` : `${userContentDir ?? "your data folder"}/${kind === "rule" ? "rules" : "skills"}`;

  const submit = () => {
    if (!valid || busy) return;
    const requestId = randomId("create");
    setBusy(true); setError("");
    const listener = (event: MessageEvent) => {
      const data = event.data;
      if (data?.type !== "instructionCreated" || data.requestId !== requestId) return;
      window.removeEventListener("message", listener);
      if (data.error) { setBusy(false); setError(String(data.error)); } else onClose();
    };
    window.addEventListener("message", listener);
    post({
      type: "createInstruction", requestId, kind, name: name.trim(), scope, description: description.trim() || undefined,
      ...(kind === "rule" ? { alwaysApply: apply === "always", globs: apply === "glob" ? globs.trim() : undefined } : {}),
    });
  };

  return (
    <SettingsDialog title={kind === "rule" ? "New rule" : "New skill"} onClose={onClose} className="modal-lg ext-dialog">
      <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <div className="modal-body">
          <label className="fc-field">
            <span>Name</span>
            <input data-dialog-autofocus value={name} onChange={(event) => setName(event.target.value)} placeholder={kind === "rule" ? "typescript-style" : "pdf-processing"} aria-describedby="ni-slug" maxLength={120} />
            <span id="ni-slug" className="fc-help">{slug ? <>Saved as <code>{kind === "rule" ? `${slug}.md` : `${slug}/SKILL.md`}</code></> : "Use letters, digits, hyphens or underscores."}</span>
          </label>
          <label className="fc-field">
            <span>Description {kind === "skill" ? "(when should the agent use it?)" : "(optional)"}</span>
            <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder={kind === "skill" ? "Use when working with PDF files" : "What this rule enforces"} maxLength={1000} />
          </label>
          {kind === "rule" && <fieldset className="ext-fieldset">
            <legend>Apply</legend>
            <label className="fc-inline"><input type="radio" name="ni-apply" checked={apply === "always"} onChange={() => setApply("always")} /> Always (injected every turn)</label>
            <label className="fc-inline"><input type="radio" name="ni-apply" checked={apply === "glob"} onChange={() => setApply("glob")} /> By file pattern</label>
            {apply === "glob" && <input aria-label="File patterns" value={globs} onChange={(event) => setGlobs(event.target.value)} placeholder="**/*.ts, src/**/*.tsx" />}
            <label className="fc-inline"><input type="radio" name="ni-apply" checked={apply === "manual"} onChange={() => setApply("manual")} /> Manual (only when mentioned)</label>
          </fieldset>}
          <fieldset className="ext-fieldset">
            <legend>Scope</legend>
            <label className="fc-inline"><input type="radio" name="ni-scope" checked={scope === "user"} onChange={() => setScope("user")} /> User - all chats (stored in your data folder)</label>
            <label className="fc-inline" title={hasFolder ? undefined : "Open a folder to create project-level items"}>
              <input type="radio" name="ni-scope" checked={scope === "project"} disabled={!hasFolder} onChange={() => setScope("project")} /> Project - this folder only
            </label>
            {!hasFolder && <span className="fc-help">Open a folder to create project-level items.</span>}
            <span className="fc-help ext-path" title={where}>{where}</span>
          </fieldset>
          {error && <div className="fc-error" role="alert">{error}</div>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={!valid || busy}>{busy ? "Creating..." : `Create ${noun}`}</button>
        </div>
      </form>
    </SettingsDialog>
  );
}
