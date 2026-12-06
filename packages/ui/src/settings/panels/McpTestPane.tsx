/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { Icon } from "../../shared/icons";
import { Select } from "../../shared/Select";
import { vscode } from "../../shared/vscode";
import type { McpServerConfig } from "../features";
import type { McpTestEvent, McpTestToolInfo } from "../extensibility";
import { commandLine } from "../mcpDraft";
import { annotationBadges, argsFromForm, initialTestState, needsConfirmation, parseArgsJson, schemaToFields, stepStates, testReducer, type CallRecord } from "../mcpTestModel";
import { randomId } from "../skillUpload";

/** How the pane talks to core. The default posts Settings messages; tests pass a fake. */
export interface McpTestApi {
  start(testId: string, config: McpServerConfig, options: { timeoutMs?: number; scope: "user" | "project" }): void;
  call(testId: string, callId: string, tool: string, args: Record<string, unknown>): void;
  cancel(testId: string): void;
  subscribe(listener: (event: McpTestEvent) => void): () => void;
}

export const windowMcpTestApi: McpTestApi = {
  start: (testId, config, options) => vscode.postMessage({ type: "mcpTestStart", testId, config, timeoutMs: options.timeoutMs, scope: options.scope }),
  call: (testId, callId, tool, args) => vscode.postMessage({ type: "mcpTestCall", testId, callId, tool, args }),
  cancel: (testId) => vscode.postMessage({ type: "mcpTestCancel", testId }),
  subscribe: (listener) => {
    const handler = (event: MessageEvent) => {
      const type = event.data?.type;
      if (typeof type === "string" && type.startsWith("mcpTest")) listener(event.data as McpTestEvent);
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  },
};

export type TestOutcome = "untested" | "running" | "ok" | "failed";

export function McpTestPane({ config, scope, api, testId, autoStart, onOutcome, onCopy = (text) => void navigator.clipboard?.writeText(text) }: {
  /** The validated config to test, or undefined while the form is invalid. */
  config: McpServerConfig | undefined;
  scope: "user" | "project";
  api: McpTestApi;
  testId: string;
  autoStart?: boolean;
  onOutcome?: (outcome: TestOutcome) => void;
  onCopy?: (text: string) => void;
}) {
  const [state, dispatch] = React.useReducer(testReducer, undefined, initialTestState);
  const [paused, setPaused] = React.useState(false);
  const logRef = React.useRef<HTMLDivElement>(null);
  const started = React.useRef(false);
  const lastKey = React.useRef("");
  const configKey = config ? JSON.stringify(config) : "";

  React.useEffect(() => api.subscribe((event) => { if ("testId" in event && event.testId === testId) dispatch({ type: "event", event }); }), [api, testId]);
  React.useEffect(() => { onOutcome?.(state.status === "idle" ? "untested" : state.status === "running" ? "running" : state.status === "ok" ? "ok" : "failed"); }, [state.status, onOutcome]);
  // Editing the definition invalidates a finished result.
  React.useEffect(() => {
    if (lastKey.current && lastKey.current !== configKey && state.status !== "running") { dispatch({ type: "reset" }); api.cancel(testId); }
  }, [configKey]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { if (!paused && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [state.log, paused]);
  React.useEffect(() => () => { api.cancel(testId); }, [api, testId]);

  const run = React.useCallback(() => {
    if (!config) return;
    lastKey.current = configKey;
    dispatch({ type: "start" });
    api.start(testId, config, { timeoutMs: config.timeoutMs, scope });
  }, [api, config, configKey, scope, testId]);
  React.useEffect(() => { if (autoStart && !started.current && config) { started.current = true; run(); } }, [autoStart, config, run]);

  const cancel = () => { api.cancel(testId); dispatch({ type: "reset" }); };
  const summary = state.summary;
  const steps = stepStates(state, config?.transport ?? "stdio");
  const logText = state.log.map((line) => `[${line.stream}] ${line.text}`).join("\n");

  return (
    <div className="mcp-test">
      {config
        ? <div className="mcp-test-will">{config.transport === "stdio" ? <>Will run: <code>{commandLine(config.command ?? "", config.args ?? [])}</code></> : <>Will connect to: <code>{config.url}</code> ({config.transport === "http" ? "streamable HTTP" : "SSE"})</>}</div>
        : <div className="fc-error">Fix the highlighted fields on the Server tab before testing.</div>}
      <div className="mcp-test-actions">
        {state.status === "running"
          ? <button type="button" className="btn-secondary" onClick={cancel}><Icon name="stop" size={12} /> Cancel test</button>
          : <button type="button" className="btn-primary" disabled={!config} onClick={run}><Icon name="play" size={12} /> {state.status === "idle" ? "Run test" : "Run again"}</button>}
        {state.status === "ok" && <span className="mcp-test-ok" role="status">Connected{summary ? ` in ${summary.elapsedMs} ms` : ""}</span>}
      </div>

      <ol className="mcp-steps" role="status" aria-label="Test progress">
        {steps.map((step) => <li key={step.id} className={`mcp-step is-${step.state}`}><span className="mcp-step-dot" aria-hidden="true" />{step.label}<span className="ext-sr"> ({step.state})</span></li>)}
      </ol>

      {state.failure && <div className="mcp-failure" role="alert">
        <div className="mcp-failure-title">{state.failure.title}</div>
        <div className="mcp-failure-hint">{state.failure.hint}</div>
        {state.failure.detail && <pre className="mcp-failure-detail">{state.failure.detail}</pre>}
        <button type="button" className="btn-ghost sm" onClick={() => onCopy(`${state.failure!.kind}: ${state.failure!.title}\n${state.failure!.hint}\n\n${state.failure!.detail ?? ""}\n\n--- log ---\n${logText}`)}><Icon name="copy" size={12} /> Copy diagnostics</button>
      </div>}

      {summary && <div className="mcp-cards">
        <div className="mcp-card"><span className="mcp-card-k">Server</span><span className="mcp-card-v">{summary.serverName ?? "unknown"}{summary.serverVersion ? ` ${summary.serverVersion}` : ""}</span></div>
        <div className="mcp-card"><span className="mcp-card-k">Protocol</span><span className="mcp-card-v">{summary.protocolVersion ?? "n/a"}</span></div>
        <div className="mcp-card"><span className="mcp-card-k">Tools</span><span className="mcp-card-v">{summary.tools.length}</span></div>
        <div className="mcp-card"><span className="mcp-card-k">Resources</span><span className="mcp-card-v">{summary.resourceCount ?? "n/a"}{summary.resourceTemplateCount ? ` (+${summary.resourceTemplateCount} templates)` : ""}</span></div>
        <div className="mcp-card"><span className="mcp-card-k">Prompts</span><span className="mcp-card-v">{summary.promptCount ?? "n/a"}</span></div>
      </div>}

      <div className="mcp-log-head">
        <span>Log</span>
        <span className="ext-head-actions">
          <label className="fc-inline"><input type="checkbox" checked={paused} onChange={(event) => setPaused(event.target.checked)} /> Pause scrolling</label>
          <button type="button" className="btn-ghost sm" disabled={!state.log.length} onClick={() => onCopy(logText)}><Icon name="copy" size={12} /> Copy log</button>
        </span>
      </div>
      <div ref={logRef} className="mcp-log" role="log" aria-live="polite" aria-label="Server log" tabIndex={0}>
        {state.log.length === 0 ? <span className="mcp-log-empty">{state.status === "idle" ? "Output from the server appears here." : "Waiting for output..."}</span>
          : state.log.map((line) => <div key={line.id} className={`mcp-log-line is-${line.stream}`}><span className="mcp-log-tag">{line.stream}</span>{line.text}</div>)}
      </div>

      {summary && <div className="mcp-tools">
        <div className="mcp-log-head"><span>Tools ({summary.tools.length})</span></div>
        {summary.tools.length === 0 && <div className="row-desc">The server exposes no tools.</div>}
        {summary.tools.map((tool) => <ToolRow key={tool.name} tool={tool} calls={Object.values(state.calls).filter((call) => call.tool === tool.name)} onRun={(args) => {
          const callId = randomId("call");
          dispatch({ type: "call", callId, tool: tool.name });
          api.call(testId, callId, tool.name, args);
        }} />)}
      </div>}
    </div>
  );
}

function ToolRow({ tool, calls, onRun }: { tool: McpTestToolInfo; calls: CallRecord[]; onRun: (args: Record<string, unknown>) => void }) {
  const [open, setOpen] = React.useState(false);
  const fields = React.useMemo(() => schemaToFields(tool.inputSchema), [tool.inputSchema]);
  const [values, setValues] = React.useState<Record<string, string | boolean | undefined>>({});
  const [json, setJson] = React.useState("{}");
  const [mode, setMode] = React.useState<"form" | "json">(fields && fields.length ? "form" : "json");
  const [error, setError] = React.useState("");
  const [confirming, setConfirming] = React.useState(false);
  const last = calls[calls.length - 1];
  const badges = annotationBadges(tool);

  const submit = () => {
    const built = mode === "form" && fields ? argsFromForm(fields, values) : parseArgsJson(json);
    if (built.error) { setError(built.error); setConfirming(false); return; }
    setError("");
    if (needsConfirmation(tool) && !confirming) { setConfirming(true); return; }
    setConfirming(false);
    onRun(built.args ?? {});
  };

  return (
    <div className="mcp-tool">
      <button type="button" className="mcp-tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? "chevD" : "chevR"} size={12} />
        <strong>{tool.name}</strong>
        {badges.map((badge) => <span key={badge} className={`badge-tag${badge === "destructive" ? " glob" : ""}`}>{badge}</span>)}
        <span className="mcp-tool-desc">{tool.description?.split("\n")[0]}</span>
      </button>
      {open && <div className="mcp-tool-body">
        {tool.description && <p className="mcp-tool-full">{tool.description}</p>}
        <details><summary>Input schema</summary><pre className="mcp-schema">{JSON.stringify(tool.inputSchema ?? {}, null, 2)}</pre></details>
        <div className="mcp-try">
          <div className="mcp-try-head"><strong>Try it</strong>
            {fields && fields.length > 0 && <span className="ext-head-actions">
              <button type="button" className={`btn-ghost sm${mode === "form" ? " is-active" : ""}`} aria-pressed={mode === "form"} onClick={() => setMode("form")}>Form</button>
              <button type="button" className={`btn-ghost sm${mode === "json" ? " is-active" : ""}`} aria-pressed={mode === "json"} onClick={() => setMode("json")}>JSON</button>
            </span>}
          </div>
          {mode === "form" && fields
            ? fields.map((field) => <label className="fc-field" key={field.name}>
              <span>{field.name}{field.required ? " *" : ""}{field.description ? ` - ${field.description}` : ""}</span>
              {field.type === "boolean" ? <input type="checkbox" checked={values[field.name] === true} onChange={(event) => setValues({ ...values, [field.name]: event.target.checked })} />
                : field.type === "enum" ? <Select value={String(values[field.name] ?? "")} onChange={(event) => setValues({ ...values, [field.name]: event.target.value })}><option value="">(unset)</option>{field.options!.map((option) => <option key={option} value={option}>{option}</option>)}</Select>
                  : <input inputMode={field.type === "string" ? undefined : "decimal"} value={String(values[field.name] ?? "")} onChange={(event) => setValues({ ...values, [field.name]: event.target.value })} />}
            </label>)
            : <textarea aria-label={`Arguments for ${tool.name} (JSON)`} rows={4} spellCheck={false} value={json} onChange={(event) => setJson(event.target.value)} />}
          {error && <div className="fc-error" role="alert">{error}</div>}
          {confirming && <div className="ext-warning" role="alert">This tool may change data. Run it with these test arguments?</div>}
          <button type="button" className="btn-secondary" disabled={last?.running} onClick={submit}>{last?.running ? "Running..." : confirming ? "Confirm and run" : "Run"}</button>
          {last && !last.running && <div className="mcp-result">
            <div className="row-desc">{last.ok ? (last.isError ? "Tool returned an error" : "Result") : "Failed"} · {last.elapsedMs} ms{last.truncated ? " · output truncated to 64 KiB" : ""}</div>
            <pre className={last.ok && !last.isError ? "" : "mcp-result-error"}>{last.text}</pre>
          </div>}
        </div>
      </div>}
    </div>
  );
}
