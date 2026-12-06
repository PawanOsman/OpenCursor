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

interface Props {
  children: React.ReactNode;
  /** Plain-text fallback shown behind "Show raw text"; evaluated lazily because it may be expensive or throw. */
  raw?: () => string;
  /** The error state clears when this value changes (for example when streaming replaces the turn object). */
  resetKey?: unknown;
  /** Smaller wording for a single block inside a message. */
  scope?: "message" | "block";
}
interface State { error: Error | null; showRaw: boolean; resetKey: unknown }

/**
 * Contains a render failure to one message or block, so a single malformed turn
 * (or persisted bad data) cannot blank the whole chat. The root ErrorBoundary stays as the last resort.
 */
export class RenderBoundary extends React.Component<Props, State> {
  state: State = { error: null, showRaw: false, resetKey: this.props.resetKey };
  static getDerivedStateFromError(error: Error): Partial<State> { return { error }; }
  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey !== state.resetKey) return { resetKey: props.resetKey, error: null, showRaw: false };
    return null;
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    try { vscode.postMessage({ type: "logError", message: String(error?.stack || error), info: info?.componentStack || undefined } as never); } catch { /* logging must never throw */ }
  }
  private rawText(): string {
    try { return this.props.raw?.() ?? ""; } catch { return ""; }
  }
  render() {
    if (!this.state.error) return this.props.children;
    const raw = this.state.showRaw ? this.rawText() : "";
    const label = this.props.scope === "block" ? "This block could not be displayed" : "This message could not be displayed";
    return (
      <div className="render-error" role="alert">
        <span className="render-error-text">{label}</span>
        {this.props.raw && (
          <button type="button" className="render-error-toggle" aria-expanded={this.state.showRaw}
            onClick={() => this.setState((s) => ({ showRaw: !s.showRaw }))}>
            {this.state.showRaw ? "Hide raw text" : "Show raw text"}
          </button>
        )}
        {this.state.showRaw && <pre className="render-error-raw">{raw || "(no text available)"}</pre>}
      </div>
    );
  }
}
