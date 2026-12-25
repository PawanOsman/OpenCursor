/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { Mode } from "../types";
import type { Tool } from "./types";

import { readFileTool, listDirTool, globTool, fileSearchTool, readLintsTool, strReplaceTool, writeTool, deleteFileTool, editNotebookTool } from "./files";
import { presentFilesTool } from "./present";
import { grepTool, rgTool, semanticSearchTool, searchDocsTool } from "./search";
import { runTerminalTool, awaitShellTool, killShellTool, writeStdinTool } from "./shell";
import { browserNavigateTool, browserInspectTool, browserScreenshotTool, browserInteractTool, browserCloseTool } from "./browser";
import { computerTool } from "./computer";
import { browserHostTool } from "./browserHost";
import { webSearchTool, webFetchTool } from "./web";
import { todoWriteTool, todoReadTool, askQuestionTool, taskTool, waitTool, switchModeTool, writePlanTool } from "./agent";
import { listAgentsTool, sendAgentMessageTool, followupAgentTool, interruptAgentTool, waitForAgentTool, messageParentTool, listConversationsTool, sendConversationMessageTool } from "./agent";
import { callMcpToolTool, fetchMcpResourceTool, listMcpResourcesTool } from "./mcp";
import { readContextTool } from "./context";
import { goToDefinitionTool, findReferencesTool, workspaceSymbolsTool, renamePreviewTool } from "./language";
import { workflowTool } from "./ultracode";
import { runChecksTool, verificationTool, getGoalTool, updateGoalTool } from "./workflow";
import { claudeMemTool, claudeMemSaveTool } from "./claudeMem";

// Public surface re-exported so the rest of the app keeps importing from "./tools".
export * from "./types";
export { TOOL_SPECS, type ToolSpec } from "./schemas";
export {
  setSubagentRunner,
  setQuestionAsker,
  disposeShellSession,
  toolTimeoutMs,
  withToolTimeout,
  setToolTimeoutOverrides,
  DEFAULT_TOOL_TIMEOUTS_SEC,
} from "./shared";

// All tools. Names/descriptions/schemas come from schemas.ts via defineTool,
// so this map is purely "tool name -> handler".
export const TOOLS: Record<string, Tool> = {
  BrowserNavigate: browserNavigateTool,
  BrowserInspect: browserInspectTool,
  BrowserScreenshot: browserScreenshotTool,
  BrowserInteract: browserInteractTool,
  BrowserClose: browserCloseTool,
  Computer: computerTool,
  Browser: browserHostTool,
  WriteStdin: writeStdinTool,
  ListAgents: listAgentsTool,
  SendAgentMessage: sendAgentMessageTool,
  FollowupAgent: followupAgentTool,
  InterruptAgent: interruptAgentTool,
  WaitForAgent: waitForAgentTool,
  MessageParent: messageParentTool,
  ListConversations: listConversationsTool,
  SendConversationMessage: sendConversationMessageTool,
  RunChecks: runChecksTool,
  GetVerificationEvidence: verificationTool,
  GetGoal: getGoalTool,
  UpdateGoal: updateGoalTool,
  GoToDefinition: goToDefinitionTool,
  FindReferences: findReferencesTool,
  WorkspaceSymbols: workspaceSymbolsTool,
  RenamePreview: renamePreviewTool,
  ReadContext: readContextTool,
  Read: readFileTool,
  ListDir: listDirTool,
  Glob: globTool,
  Grep: grepTool,
  Rg: rgTool,
  SemanticSearch: semanticSearchTool,
  SearchDocs: searchDocsTool,
  FileSearch: fileSearchTool,
  ReadLints: readLintsTool,
  TodoWrite: todoWriteTool,
  TodoRead: todoReadTool,
  WebSearch: webSearchTool,
  WebFetch: webFetchTool,
  Task: taskTool,
  Wait: waitTool,
  AskQuestion: askQuestionTool,
  WritePlan: writePlanTool,
  StrReplace: strReplaceTool,
  Write: writeTool,
  Delete: deleteFileTool,
  PresentFiles: presentFilesTool,
  Shell: runTerminalTool,
  AwaitShell: awaitShellTool,
  KillShell: killShellTool,
  EditNotebook: editNotebookTool,
  CallMcpTool: callMcpToolTool,
  FetchMcpResource: fetchMcpResourceTool,
  ListMcpResources: listMcpResourcesTool,
  SwitchMode: switchModeTool,
  Workflow: workflowTool,
  ClaudeMem: claudeMemTool,
  ClaudeMemSave: claudeMemSaveTool,
};

// Mutating tools (loop uses these for approval gating / serialized execution).
// Messaging another conversation makes that conversation's agent act with ITS permissions, so the read-only modes never offer it.
const READ_ONLY_EXCLUDED = new Set(["SendConversationMessage"]);

export const MUTATING_TOOLS = new Set(["StrReplace", "Write", "Delete", "Shell", "EditNotebook"]);
// File-editing tools (loop uses these for the auto-edit gate + afterEdit hook).
export const EDIT_TOOLS = new Set(["StrReplace", "Write", "Delete", "EditNotebook"]);
// Saving a plan is an explicit exception to Plan's read-only tool set.
const PLAN_WRITE_MODES = new Set<Mode>(["plan", "agent", "debug"]);

// Multitask is a coordinator: it delegates to subagents (Task), manages todos,
// and may read/search — but it must never mutate files or the shell itself.
const MULTITASK_BLOCKED = new Set(["StrReplace", "Write", "Delete", "EditNotebook", "Shell", "RunChecks", "WritePlan", "CallMcpTool", "FetchMcpResource", "ClaudeMemSave"]);
for (const name of ["WriteStdin", "BrowserNavigate", "BrowserInspect", "BrowserScreenshot", "BrowserInteract", "BrowserClose", "Computer", "Browser"]) MULTITASK_BLOCKED.add(name);
export const MULTITASK_TOOLS = new Set(
  Object.keys(TOOLS).filter((name) => !MULTITASK_BLOCKED.has(name)),
);

export function toolsForMode(mode: Mode): Tool[] {
  return Object.entries(TOOLS)
    .filter(([name, t]) => {
      if (name === "WritePlan") return PLAN_WRITE_MODES.has(mode);
      // Ultracode workflows run in every mode: their agents inherit the mode (read-only in ask and plan, full tools elsewhere);
      // the loop only offers the tool when the session switch is on.
      if (name === "Workflow") return true;
      // Project mode is a team lead: same coordinator restrictions as multitask.
      if (mode === "multitask" || mode === "project") return MULTITASK_TOOLS.has(name);
      // ask + plan are read-only: no mutating tools. agent/debug: everything.
      if (mode === "agent" || mode === "debug") return true;
      return !t.mutating && !READ_ONLY_EXCLUDED.has(name);
    })
    .map(([, t]) => t);
}

export const schemasForMode = (mode: Mode) => toolsForMode(mode).map((t) => t.schema);
