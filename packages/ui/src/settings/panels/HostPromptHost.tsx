/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { vscode } from "../../shared/vscode";
import { SettingsDialog } from "./SettingsDialog";
import { HOST_PROMPT_LIMITS, confirmDefaultIndex, confirmTitle, isDestructiveLabel, parseQuestionMessage, type HostQuestionMessage } from "../../shared/hostPrompt";

/**
 * In the desktop app the core cannot open VS Code's input boxes, pick lists and confirmations: it asks the settings page instead
 * (hostPrompt) and waits for the answer (hostPromptResult). Several questions can be pending; they are shown one at a time.
 */
export type HostPrompt = Exclude<HostQuestionMessage, { kind: "view" }>;

const DEFAULT_TITLE = "OpenCursor";

function answer(id: string, value: unknown) { vscode.postMessage({ type: "hostPromptResult", id, value }); }

function InputPrompt({ prompt, done }: { prompt: Extract<HostPrompt, { kind: "input" }>; done: (value: string | undefined) => void }) {
  const [value, setValue] = React.useState(prompt.value ?? "");
  const label = prompt.prompt || prompt.placeholder || "Value";
  return <SettingsDialog title={prompt.title || DEFAULT_TITLE} onClose={() => done(undefined)} className="host-prompt">
    <form onSubmit={event => { event.preventDefault(); done(value); }}>
      <div className="modal-body">
        <label className="fc-field"><span>{label}</span>
          <input data-dialog-autofocus aria-label={label} type={prompt.password ? "password" : "text"} value={value} placeholder={prompt.placeholder}
            autoComplete="off" spellCheck={false} onChange={event => setValue(event.target.value)} /></label>
        {prompt.error && <div className="fc-error" role="alert">{prompt.error}</div>}
      </div>
      <div className="modal-foot">
        <button type="button" className="btn-ghost" onClick={() => done(undefined)}>Cancel</button>
        <button type="submit" className="btn-primary">OK</button>
      </div>
    </form>
  </SettingsDialog>;
}

function PickPrompt({ prompt, done }: { prompt: Extract<HostPrompt, { kind: "pick" }>; done: (value: number[] | undefined) => void }) {
  const [chosen, setChosen] = React.useState<number[]>(() => prompt.many || !prompt.items.length ? [] : [0]);
  const toggle = (index: number) => setChosen(previous => prompt.many
    ? (previous.includes(index) ? previous.filter(item => item !== index) : [...previous, index])
    : [index]);
  return <SettingsDialog title={prompt.title || prompt.placeholder || DEFAULT_TITLE} onClose={() => done(undefined)} className="host-prompt">
    <form onSubmit={event => { event.preventDefault(); if (chosen.length) done(chosen); }}>
      <div className="modal-body">
        {prompt.title && prompt.placeholder && <p className="panel-hint">{prompt.placeholder}</p>}
        <div className="host-pick-list" role={prompt.many ? "group" : "radiogroup"} aria-label={prompt.title || prompt.placeholder || "Choices"}>
          {prompt.items.map((item, index) => <label key={index} className={"host-pick-item" + (chosen.includes(index) ? " selected" : "")}
            onDoubleClick={() => { if (!prompt.many) done([index]); }}>
            <input type={prompt.many ? "checkbox" : "radio"} name="host-pick" data-dialog-autofocus={index === 0 || undefined} checked={chosen.includes(index)} onChange={() => toggle(index)} />
            <span className="host-pick-text">
              <span className="host-pick-label">{item.label}</span>
              {item.description && <span className="host-pick-desc">{item.description}</span>}
              {item.detail && <span className="host-pick-desc">{item.detail}</span>}
            </span>
          </label>)}
        </div>
      </div>
      <div className="modal-foot">
        <button type="button" className="btn-ghost" onClick={() => done(undefined)}>Cancel</button>
        <button type="submit" className="btn-primary" disabled={!chosen.length}>OK</button>
      </div>
    </form>
  </SettingsDialog>;
}

function ConfirmPrompt({ prompt, done }: { prompt: Extract<HostPrompt, { kind: "confirm" }>; done: (value: string | undefined) => void }) {
  // The same rule as the main window's host (shared/hostPrompt.ts): Cancel starts focused unless the one choice is harmless.
  const defaultIndex = confirmDefaultIndex(prompt.buttons);
  return <SettingsDialog title={confirmTitle(prompt.level)} onClose={() => done(undefined)} className="host-prompt">
    <div className="modal-body" role="document">
      <p className={"host-prompt-message" + (prompt.level === "error" ? " error" : "")}>{prompt.message}</p>
      {prompt.detail && <p className="panel-hint" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{prompt.detail}</p>}
    </div>
    <div className="modal-foot">
      {prompt.buttons.length > 0 && <button type="button" className="btn-ghost" data-dialog-autofocus={defaultIndex < 0 || undefined} onClick={() => done(undefined)}>Cancel</button>}
      {prompt.buttons.map((label, index) => <button key={index} type="button" data-dialog-autofocus={index === defaultIndex || undefined}
        className={isDestructiveLabel(label) ? "btn-danger" : "btn-primary"} onClick={() => done(label)}>{label}</button>)}
      {prompt.buttons.length === 0 && <button type="button" data-dialog-autofocus className="btn-primary" onClick={() => done(undefined)}>OK</button>}
    </div>
  </SettingsDialog>;
}

export function HostPromptHost() {
  const [queue, setQueue] = React.useState<HostPrompt[]>([]);
  React.useEffect(() => {
    const handler = (event: MessageEvent) => {
      const message = event.data;
      if (!message || message.type !== "hostPrompt") return;
      const { type: _type, ...rest } = message;
      // The same shape check as the main window's host; the viewer is never shown here (the main window shows it).
      const prompt = parseQuestionMessage(rest);
      if (!prompt || prompt.kind === "view") return;
      setQueue(previous => previous.some(item => item.id === prompt.id) || previous.length >= HOST_PROMPT_LIMITS.pending ? previous : [...previous, prompt]);
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, []);
  const current = queue[0];
  if (!current) return null;
  const done = (value: unknown) => { answer(current.id, value); setQueue(previous => previous.filter(item => item.id !== current.id)); };
  // Keyed by id so each question starts with fresh field state.
  if (current.kind === "input") return <InputPrompt key={current.id} prompt={current} done={done} />;
  if (current.kind === "pick") return <PickPrompt key={current.id} prompt={current} done={done} />;
  return <ConfirmPrompt key={current.id} prompt={current} done={done} />;
}
