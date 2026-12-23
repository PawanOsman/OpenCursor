/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { BrowserWindow } from "electron";
import type { MockProvider } from "./smoke";

/**
 * Per-session composer state check, driven through the real UI of the built app against the mock provider.
 * Phase 1 builds sessions and checks defaults / session-local edits / the tool list; phase 2 (a restart on the same
 * isolated data root) checks that everything was remembered. Nothing here touches the real mouse, keyboard or profile:
 * the Computer tool is only checked in the request the mock provider receives, it is never called.
 */
export interface SessionsSmokeHooks {
  phase: 1 | 2;
  dir: string;
  shots?: string;
  post(message: unknown): void;
  messages: unknown[];
}

interface View {
  type: string; convId?: string;
  state: {
    started: boolean; model: string; mode: string; personaId: string; agentApproval?: string; fromDefaults: boolean;
    agentRules: Record<string, { mode: string; allowlist: string[]; denylist: string[] }>; agentRulesCustomised: boolean;
    approvalPolicy: Record<string, { mode: string; allowlist: string[]; denylist: string[] }>;
    computer: {
      available: boolean; masterEnabled: boolean; enabled: boolean; effective: boolean; approval: string; fullConfirmed: boolean; customised: boolean;
      custom: { approval: string; maxActionsPerRun: number; allowedApps: string[]; permissions: Record<string, string> };
    };
  };
}

const HELPERS = `const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return null; await wait(100); } };
const chip = () => document.querySelector('.composer-computer-trigger');
const approval = () => document.querySelector('.composer-approval-trigger');`;

export async function runSessionsSmoke(win: BrowserWindow, mock: MockProvider, hooks: SessionsSmokeHooks): Promise<Record<string, unknown>> {
  const steps: string[] = [];
  const run = <T>(body: string): Promise<T> => win.webContents.executeJavaScript(`(async () => { ${HELPERS}\n${body}\n})()`);
  const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const check = (ok: unknown, message: string): void => { if (!ok) throw new Error(`Sessions smoke: ${message}`); };
  const until = async <T>(label: string, fn: () => Promise<T | undefined | false | null> | T | undefined | false | null, ms = 15000): Promise<T> => {
    const start = Date.now();
    for (;;) {
      const value = await fn();
      if (value) return value as T;
      if (Date.now() - start > ms) throw new Error(`Sessions smoke: timed out waiting for ${label}`);
      await wait(120);
    }
  };
  const shot = async (name: string): Promise<void> => {
    if (!hooks.shots) return;
    await fs.mkdir(hooks.shots, { recursive: true });
    await win.webContents.capturePage(); win.webContents.invalidate(); await wait(400);
    await fs.writeFile(path.join(hooks.shots, `${hooks.phase}-${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  /** Newest sessionState message for a conversation (undefined convId = the new session). */
  const last = (convId?: string): View | undefined => {
    for (let index = hooks.messages.length - 1; index >= 0; index--) {
      const message = hooks.messages[index] as View;
      if (message?.type === "sessionState" && message.convId === convId) return message;
    }
    return undefined;
  };
  const lastAny = (): View | undefined => {
    for (let index = hooks.messages.length - 1; index >= 0; index--) { const message = hooks.messages[index] as View; if (message?.type === "sessionState") return message; }
    return undefined;
  };
  const chipOn = () => run<boolean>("const c = await until(chip); return !!c && c.getAttribute('aria-pressed') === 'true';");
  const chipPresent = () => run<boolean>("return !!chip();");
  const click = (selector: string) => run<boolean>(`const el = await until(() => document.querySelector(${JSON.stringify(selector)})); if (!el || el.disabled) return false; el.click(); return true;`);
  const clickText = (scope: string, text: string) => run<boolean>(`
    const root = await until(() => document.querySelector(${JSON.stringify(scope)}));
    if (!root) return false;
    const el = [...root.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(text)}) && !b.disabled);
    if (!el) return false; el.click(); return true;`);
  const fresh = async (): Promise<View> => {
    // A new session: the host answers with sessionState (convId undefined) right after the empty conversation is shown.
    const before = hooks.messages.length;
    hooks.post({ type: "newConversation" });
    return until("new-session state", () => { for (let index = hooks.messages.length - 1; index >= before; index--) { const m = hooks.messages[index] as View; if (m?.type === "sessionState" && m.convId === undefined) return m; } return undefined; });
  };
  const open = async (id: string): Promise<View> => {
    const before = hooks.messages.length;
    hooks.post({ type: "selectConversation", id });
    return until(`state of ${id}`, () => { for (let index = hooks.messages.length - 1; index >= before; index--) { const m = hooks.messages[index] as View; if (m?.type === "sessionState" && m.convId === id) return m; } return undefined; });
  };
  const chatRequests = () => mock.requests.filter(r => r.body.stream !== false);
  const send = async (text: string): Promise<{ tools: string[]; prompt: string; system: string }> => {
    const before = chatRequests().length;
    await run(`const c = await until(() => document.querySelector('[contenteditable="true"]')); c.focus();`);
    win.webContents.focus();
    await win.webContents.insertText(text);
    const clicked = await run<boolean>(`const b = await until(() => { const s = document.querySelector('button[aria-label="Send"]'); return s && !s.disabled ? s : null; }); if (!b) return false; b.click(); return true;`);
    check(clicked, `could not press Send for "${text}"`);
    const request = await until("a provider request", () => chatRequests().length > before ? chatRequests()[before] : undefined, 30000);
    await until("the run to finish", () => run<boolean>("return !document.querySelector('button[aria-label=\"Stop\"]');"), 30000);
    await wait(500);
    const flat = (content: unknown): string => typeof content === "string" ? content : Array.isArray(content) ? content.map(part => (part as { text?: string }).text ?? "").join("") : "";
    const system = ((request.body.messages ?? []) as Array<{ role?: string; content?: unknown }>).filter(message => message.role === "system").map(message => flat(message.content)).join("\n");
    return { tools: (request.body.tools ?? []).map(t => t.function?.name ?? ""), prompt: JSON.stringify(request.body.messages ?? []), system };
  };
  const label = () => run<string>("const a = approval(); return a ? (a.getAttribute('aria-label') || '') : '';");
  /** Opens the model picker and chooses the first model that is not the active one; returns how many were listed. */
  const pickOtherModel = async (): Promise<number> => {
    await click(".model-select");
    // The picker opens on the current model; the list is behind "Change model".
    const listed = await run<number>(`
      const change = await until(() => document.querySelector(".model-picker .mp-change, .model-picker .mp-search"));
      if (change && change.classList.contains("mp-change")) change.click();
      const items = await until(() => { const l = [...document.querySelectorAll('.model-picker .model-item[aria-label^="Select"]')]; return l.length > 1 ? l : null; });
      if (!items) return 0;
      const el = items.find(e => !e.classList.contains('active')); el.click(); await wait(300); return items.length;`);
    return listed;
  };
  const statePath = path.join(hooks.dir, "sessions-smoke-state.json");
  const windows = () => BrowserWindow.getAllWindows().length;
  const dialogOpen = () => run<boolean>("return !!document.querySelector('.rules-dialog[role=\"dialog\"][aria-modal=\"true\"]');");
  const pressEscape = () => run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await wait(350);");
  /** Opens the approval popover and the Custom dialog of one column (1 = agent actions, 2 = computer use). */
  const openCustom = async (column: 1 | 2): Promise<void> => {
    if (!(await run<boolean>("return !!document.querySelector('.approval-menu');"))) check(await click(".composer-approval-trigger"), "could not open the approval chip");
    await until("approval menu", () => run<boolean>("return !!document.querySelector('.approval-menu');"));
    check(await clickText(`.approval-menu-column:nth-child(${column})`, "Custom"), `could not click Custom in column ${column}`);
    await until("the Custom dialog", dialogOpen);
  };
  const chooseInDialog = (selectLabel: string, option: string) => run<boolean>(`
    const trigger = await until(() => document.querySelector('.rules-dialog [aria-label=${JSON.stringify(selectLabel)}]'));
    if (!trigger) return false; trigger.click(); await wait(200);
    const item = [...document.querySelectorAll('[role="option"]')].find(o => o.textContent.trim() === ${JSON.stringify(option)});
    if (!item) return false; item.click(); await wait(200); return true;`);
  const setField = (ariaLabel: string, value: string) => run<boolean>(`
    const input = await until(() => document.querySelector('.rules-dialog input[aria-label=${JSON.stringify(ariaLabel)}]'));
    if (!input) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await wait(150); return true;`);
  const saveDialog = async (): Promise<void> => { check(await click(".rules-dialog-foot .btn-primary"), "could not press Save"); await until("the dialog to close", async () => !(await dialogOpen())); };
  const pickPersona = (name: string) => run<boolean>(`
    const trigger = await until(() => document.querySelector('[aria-label="Persona"]'));
    if (!trigger) return false; trigger.click(); await wait(200);
    const item = [...document.querySelectorAll('[role="option"]')].find(o => o.textContent.trim() === ${JSON.stringify(name)});
    if (!item) return false; item.click(); await wait(250); return true;`);
  const personaShown = () => run<string>("const t = document.querySelector('[aria-label=\"Persona\"]'); return t ? t.textContent.trim() : '';");

  await until("the composer", () => run<boolean>("return !!document.querySelector('[contenteditable=\"true\"]');"));

  if (hooks.phase === 1) {
    // A. fresh profile: chip present, off, master off.
    await until("the first session state", () => last(undefined));
    const first = last(undefined)!;
    check(first.state.computer.available, `computer use unavailable on this host: ${JSON.stringify(first.state.computer)}`);
    check(!first.state.computer.masterEnabled && !first.state.computer.enabled, "fresh profile should start with computer use off");
    check(await chipPresent() && !(await chipOn()), "computer chip should be shown and off");
    await shot("01-fresh");
    steps.push("fresh profile: chip off");

    // B. enabling asks to turn the master switch on, then enables the session.
    check(await click(".composer-computer-trigger"), "could not click the computer chip");
    check(await until("master dialog", () => run<boolean>("return !!document.querySelector('.computer-dialog');")), "master-off confirm dialog did not open");
    await shot("02-master-dialog");
    check(await click(".computer-dialog [data-confirm]"), "could not confirm the dialog");
    await until("chip on", chipOn);
    const on = await until("enabled state", () => { const v = last(undefined); return v?.state.computer.enabled && v.state.computer.masterEnabled ? v : undefined; });
    check(on.state.computer.approval === "ask", `default computer approval should be ask, got ${on.state.computer.approval}`);
    steps.push("chip on via master confirm");

    // C. combined popover.
    check(await click(".composer-approval-trigger"), "could not open the approval chip");
    check(await until("combined menu", () => run<boolean>("return !!document.querySelector('.approval-menu.is-combined');")), "approval menu is not the combined one with computer use on");
    await shot("03-combined-menu");
    check(await clickText(".approval-menu-column:nth-child(2)", "Ask for new apps"), "could not choose Ask for new apps");
    await wait(300);
    if (!(await run<boolean>("return !!document.querySelector('.approval-menu.is-combined');"))) await click(".composer-approval-trigger");
    check(await clickText(".approval-menu-column:nth-child(1)", "Approve for me"), "could not choose Approve for me");
    await until("new-apps and review", () => { const v = last(undefined); return v?.state.agentApproval === "review" && v.state.computer.approval === "new-apps"; });
    await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(300);");
    if (await run<boolean>("return !!document.querySelector('.approval-menu');")) await click(".composer-approval-trigger");
    const chipLabel = await label();
    check(/Approve for me/.test(chipLabel) && /Computer: New apps/.test(chipLabel), `chip label should summarise both, got "${chipLabel}"`);
    await shot("04-chip-label");
    steps.push(`combined menu ok ("${chipLabel}")`);

    // D. model (second model becomes the default).
    const modelBefore = last(undefined)!.state.model;
    const listed = await pickOtherModel();
    check(listed >= 2, `expected two models, got ${listed}`);
    const modelState = await until("model default", () => { const v = last(undefined); return v?.state.model && v.state.model !== modelBefore ? v : undefined; });
    check(modelState.state.model, "model was not chosen");
    const modelB = modelState.state.model;
    steps.push(`model default ${modelB}`);

    // E. first message: Computer tool and the opt-in guidance reach the model.
    const run1 = await send("hello one");
    check(run1.tools.includes("Computer"), `Computer tool missing from request tools: ${run1.tools.join(",")}`);
    check(/turned on Computer use for this session/i.test(run1.prompt), "opt-in guidance missing from the system prompt");
    const conv1 = await until("conv1 id", () => { const v = lastAny(); return v?.convId && v.state.started ? v.convId : undefined; });
    steps.push("tool + prompt present when on");

    // F. a second new session starts from the defaults.
    const second = await fresh();
    check(second.state.computer.enabled && second.state.computer.approval === "new-apps" && second.state.agentApproval === "review" && second.state.model === modelB && second.state.fromDefaults, `new session did not start from defaults: ${JSON.stringify(second.state)}`);
    check(await chipOn(), "chip should show on in the next new session");
    check(/Approve for me/.test(await label()) && /New apps/.test(await label()), "approval chip should show the defaults");
    await shot("05-new-session-defaults");
    steps.push("defaults propagate to the next new session");

    // G. edits in a started session stay local.
    const s1 = await open(conv1);
    check(s1.state.started && s1.state.computer.enabled && s1.state.model === modelB, `conv1 not restored: ${JSON.stringify(s1.state)}`);
    check(await click(".composer-computer-trigger"), "could not toggle computer use off in conv1");
    await until("conv1 off", () => { const v = last(conv1); return v && !v.state.computer.enabled; });
    const lc = await pickOtherModel();
    await shot("06a-after-pick");
    if (!(await until("model change", () => { const v = last(conv1); return v && v.state.model !== modelB; }, 4000).catch(() => false))) throw new Error(`Sessions smoke: model did not change in conv1 (listed ${lc}); state ${JSON.stringify(last(conv1)?.state)}; ui ${await run<string>("const m = document.querySelector('.model-select'); return m ? m.textContent : 'none';")}`);
    const conv1State = await until("conv1 model changed", () => { const v = last(conv1); return v && v.state.model !== modelB ? v : undefined; });
    const modelA = conv1State.state.model;
    const third = await fresh();
    check(third.state.computer.enabled && third.state.model === modelB && third.state.computer.approval === "new-apps", `started-session edit leaked into the defaults: ${JSON.stringify(third.state)}`);
    const back = await open(conv1);
    check(!back.state.computer.enabled && back.state.model === modelA, `conv1 lost its own state: ${JSON.stringify(back.state)}`);
    check(!(await chipOn()), "conv1 chip should be off");
    await shot("06-conv1-off");
    const run2 = await send("hello two");
    check(!run2.tools.includes("Computer"), "Computer tool still offered with the toggle off");
    check(!/turned on Computer use for this session/i.test(run2.prompt), "opt-in guidance still in the prompt with the toggle off");
    steps.push("session-local edits, tool + prompt absent when off");

    // H. toggling in an unsent session changes the defaults.
    await fresh();
    check(await click(".composer-computer-trigger"), "could not turn computer use off in a new session");
    await until("defaults off", () => { const v = last(undefined); return v && !v.state.computer.enabled; });
    const run3 = await send("hello three");
    check(!run3.tools.includes("Computer"), "Computer tool offered in a session created with it off");
    const conv2 = await until("conv2 id", () => { const v = lastAny(); return v?.convId && v.convId !== conv1 && v.state.started ? v.convId : undefined; });
    const fourth = await fresh();
    check(!fourth.state.computer.enabled, "default should now be off");
    check(!(await chipOn()), "chip should be off in the next new session");
    steps.push("unsent toggle changes the default");

    // I. Full access: gated by the dialog, then a default.
    check(await click(".composer-computer-trigger"), "could not turn computer use on again");
    await until("on again", () => { const v = last(undefined); return v?.state.computer.enabled; });
    check(await click(".composer-approval-trigger"), "could not open approvals");
    check(await clickText(".approval-menu-column:nth-child(2)", "Full access"), "could not choose computer Full access");
    check(await until("full access dialog", () => run<boolean>("return !!document.querySelector('.computer-dialog.is-wide');")), "Full access dialog did not open");
    const gated = await run<boolean>("return document.querySelector('.computer-dialog [data-confirm]').disabled;");
    check(gated, "Full access confirm must stay disabled until acknowledged");
    check(last(undefined)?.state.computer.approval !== "full", "Full access applied before confirmation");
    await shot("07-full-dialog");
    await run("document.querySelector('.computer-dialog input[type=checkbox]').click(); await wait(200);");
    check(await click(".computer-dialog [data-confirm]"), "could not confirm Full access");
    await until("full access state", () => { const v = last(undefined); return v?.state.computer.approval === "full" && v.state.computer.fullConfirmed ? v : undefined; });
    await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(300);");
    await shot("08-full-chip");
    const run4 = await send("hello four");
    check(run4.tools.includes("Computer"), "Computer missing in the Full access session");
    const conv3 = await until("conv3 id", () => { const v = lastAny(); return v?.convId && v.convId !== conv1 && v.convId !== conv2 && v.state.started ? v.convId : undefined; });
    const fifth = await fresh();
    check(fifth.state.computer.enabled && fifth.state.computer.approval === "full", `confirmed Full access should be the default: ${JSON.stringify(fifth.state.computer)}`);
    const warned = await run<boolean>("return approval().classList.contains('is-full-access');");
    check(warned, "inherited Full access must be shown with the warning style");
    await shot("09-full-default");
    // back to a safe default for the restart phase
    check(await click(".composer-approval-trigger"), "could not reopen approvals");
    check(await clickText(".approval-menu-column:nth-child(2)", "Ask for every action"), "could not go back to Ask");
    await until("default ask", () => { const v = last(undefined); return v?.state.computer.approval === "ask"; });
    steps.push("Full access gated by the dialog and visible as a default");

    // J. Persona: what you pick in a new session becomes the default for the sessions created after it.
    await fresh();
    check(await pickPersona("Cybersecurity Researcher"), "could not pick the Cybersecurity Researcher persona");
    await until("persona default", () => last(undefined)?.state.personaId === "cybersecurity");
    const personaSecond = await fresh();
    check(personaSecond.state.personaId === "cybersecurity" && personaSecond.state.fromDefaults, `persona default did not reach the next new session: ${JSON.stringify(personaSecond.state.personaId)}`);
    check((await personaShown()).includes("Cybersecurity Researcher"), "persona select should show the inherited persona");
    const runP = await send("hello persona");
    check(/senior cybersecurity researcher/.test(runP.system), "the persona is missing from the system prompt");
    const convP = await until("persona conv id", () => { const v = lastAny(); return v?.convId && v.state.started && v.state.personaId === "cybersecurity" ? v.convId : undefined; });
    await fresh();
    check(await pickPersona("Code Mentor"), "could not pick the Code Mentor persona");
    await until("persona default 2", () => last(undefined)?.state.personaId === "teacher");
    const pBack = await open(convP);
    check(pBack.state.personaId === "cybersecurity", `the started session lost its persona: ${pBack.state.personaId}`);
    const runP2 = await send("hello persona again");
    check(/senior cybersecurity researcher/.test(runP2.system) && !/patient, encouraging code mentor/.test(runP2.system), "the session must keep its own persona in the request");
    steps.push("persona: default propagates, the session keeps its own, the request carries it");

    // K. Agent Custom: an in-window modal with the Settings rules, stored per session; unsent edits become the default.
    await fresh();
    const windowsBefore = windows();
    await openCustom(1);
    check(windows() === windowsBefore, `the Custom dialog opened a window (${windowsBefore} -> ${windows()})`);
    check(await dialogOpen(), "agent Custom dialog is not an aria-modal in-window dialog");
    const agentCards = await run<number>("return document.querySelectorAll('.rules-dialog .feature-card').length;");
    check(agentCards === 6, `agent Custom dialog should list six action types, got ${agentCards}`);
    await wait(1500); await shot("10-agent-custom-dialog");
    check(await chooseInDialog("Terminal Commands approval", "Deny"), "could not set the Terminal Commands rule");
    check(await run<boolean>("const head = document.querySelector('.rules-dialog .feature-card .fc-head'); head.click(); await wait(200); const input = document.querySelector('.rules-dialog .fc-body input[type=text]'); if (!input) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'echo smoke-ok'); input.dispatchEvent(new Event('input', { bubbles: true })); await wait(100); input.parentElement.querySelector('button').click(); await wait(200); return true;"), "could not add an allow pattern");
    await wait(1500); await shot("11-agent-custom-edited");
    await pressEscape();
    check(!(await dialogOpen()), "Escape should close the agent Custom dialog");
    check(last(undefined)?.state.agentApproval !== "custom" || last(undefined)?.state.agentRules.shell.mode !== "deny", "cancelling the dialog must not save anything");
    check(await run<boolean>("return document.activeElement === document.querySelector('.composer-approval-trigger');"), "focus should return to the approval chip");
    await openCustom(1);
    check(await chooseInDialog("Terminal Commands approval", "Deny"), "could not set the Terminal Commands rule (2)");
    await saveDialog();
    const agentDefault = await until("agent custom default", () => { const v = last(undefined); return v?.state.agentApproval === "custom" && v.state.agentRules.shell.mode === "deny" ? v : undefined; });
    check(agentDefault.state.fromDefaults, "saved rules in an unsent session are the Settings rules, shown for the new session");
    check(/Custom/.test(await label()), `approval chip should say Custom, got "${await label()}"`);
    const agentNext = await fresh();
    check(agentNext.state.agentApproval === "custom" && agentNext.state.agentRules.shell.mode === "deny" && agentNext.state.approvalPolicy.shell.mode === "deny", `agent Custom did not reach the next new session: ${JSON.stringify(agentNext.state.agentRules.shell)}`);
    await send("hello rules");
    const convK = await until("agent custom conv id", () => { const v = lastAny(); return v?.convId && v.state.started && v.state.agentApproval === "custom" ? v.convId : undefined; });
    await openCustom(1);
    check(await chooseInDialog("Terminal Commands approval", "Allow"), "could not change the rule in the started session");
    await saveDialog();
    await until("session rule change", () => last(convK)?.state.agentRules.shell.mode === "allow");
    const afterEdit = await fresh();
    check(afterEdit.state.agentRules.shell.mode === "deny", "an edit after the first message must not change the new-session default");
    const kBack = await open(convK);
    check(kBack.state.agentRules.shell.mode === "allow" && kBack.state.approvalPolicy.shell.mode === "allow", "the started session lost its own rules");
    steps.push("agent Custom: in-window dialog, per session, default for new sessions");

    // L. Computer Custom: the full Settings rules editor, stored per session; the request prompt reflects the rules.
    await fresh();
    check(await chipOn(), "computer use should be on in the new session");
    await openCustom(2);
    check(windows() === windowsBefore, "the computer Custom dialog opened a window");
    const permissionRows = await run<number>("return document.querySelectorAll('.rules-dialog [aria-label$=\" permission\"]').length;");
    check(permissionRows === 24, `computer Custom dialog should show all 24 actions, got ${permissionRows}`);
    await wait(1500); await shot("12-computer-custom-dialog");
    await run("const scroll = document.querySelector('.rules-dialog-scroll'); scroll.scrollTop = scroll.scrollHeight / 3; await wait(200);");
    await wait(1500); await shot("13-computer-custom-dialog-scrolled");
    check(await setField("Actions per run", "50"), "could not edit the limit before the reset");
    check(await click(".rules-dialog-foot .btn-ghost"), "could not press Reset to global defaults");
    check(await run<boolean>("return document.querySelector('.rules-dialog input[aria-label=\"Actions per run\"]').value === '100';"), "reset should restore the global limit");
    check(await chooseInDialog("Type text permission", "Deny"), "could not deny the type action");
    check(await chooseInDialog("Approval mode", "Ask for new apps"), "could not set the approval mode");
    check(await setField("Actions per run", "7"), "could not set the limit");
    check(await setField("Add to Allowed apps", "notepad"), "could not type an allowed app");
    check(await run<boolean>("const input = document.querySelector('.rules-dialog input[aria-label=\"Add to Allowed apps\"]'); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await wait(200); return true;"), "could not add the allowed app");
    await saveDialog();
    const cDefault = await until("computer custom default", () => { const v = last(undefined); return v?.state.fromDefaults && v.state.computer.custom.maxActionsPerRun === 7 ? v : undefined; });
    check(cDefault.state.computer.custom.permissions.type === "deny" && cDefault.state.fromDefaults, "computer rules saved in an unsent session should be the default");
    check(/Computer: New apps/.test(await label()), `approval chip should summarise the rules' approval mode, got "${await label()}"`);
    await shot("14-computer-custom-chip");
    const cNext = await fresh();
    check(cNext.state.computer.approval === "new-apps" && cNext.state.computer.custom.maxActionsPerRun === 7 && cNext.state.computer.custom.allowedApps.includes("notepad"), "computer Custom did not reach the next new session");
    const runC = await send("hello custom computer");
    check(runC.tools.includes("Computer"), "Computer tool missing in the Custom session");
    check(/At most 7 actions per run/.test(runC.system), "the system prompt should carry the session's limit");
    check(/Turned off by the user[^\n]*\btype\b/.test(runC.system), "the system prompt should list the denied type action");
    const convC = await until("computer custom conv id", () => { const v = lastAny(); return v?.convId && v.state.started && ![conv1, conv2, conv3, convP, convK].includes(v.convId) ? v.convId : undefined; });
    await openCustom(2);
    check(await setField("Actions per run", "11"), "could not change the limit in the started session");
    await saveDialog();
    await until("session computer edit", () => last(convC)?.state.computer.custom.maxActionsPerRun === 11);
    const cAfter = await fresh();
    check(cAfter.state.computer.custom.maxActionsPerRun === 7, "an edit after the first message must not change the default");
    await open(convC);
    const runC2 = await send("again custom computer");
    check(/At most 11 actions per run/.test(runC2.system) && !/At most 7 actions per run/.test(runC2.system), "the started session must run with its own rules");
    // Full access is still its own confirmed choice: it never comes out of the Custom dialog.
    check(!(await run<boolean>("return !!document.querySelector('.computer-dialog');")), "no confirmation dialog should be open");
    await fresh();
    steps.push("computer Custom: all 24 actions, per session, default for new sessions, prompt reflects the rules");

    // M. Item 1: the Settings values ARE the defaults. Nothing hidden is kept, the feature store holds what the composer chose.
    await wait(1800); // the memento flushes in the background
    const globalState = JSON.parse(await fs.readFile(path.join(hooks.dir, "global-state.json"), "utf8")) as Record<string, any>;
    const stored = (globalState["ocursor.features"] ?? {}) as Record<string, any>;
    check(!("ocursor.sessionDefaults.v1" in globalState), "the hidden sessionDefaults record must not exist any more");
    check(stored.activePersonaId === "teacher", `the composer persona should be Settings > default persona, got ${stored.activePersonaId}`);
    check(stored.approvalPolicy?.shell?.mode === "deny", `the Custom agent rule should be in Settings > Behavior, got ${JSON.stringify(stored.approvalPolicy?.shell)}`);
    check(stored.computerUse?.approval === "new-apps" && stored.computerUse?.maxActionsPerRun === 7, `the computer rules should be in Settings > Computer use, got ${JSON.stringify([stored.computerUse?.approval, stored.computerUse?.maxActionsPerRun])}`);
    check(stored.newChat?.computerEnabled === true, `Computer use for new chats should be stored, got ${JSON.stringify(stored.newChat)}`);
    steps.push("defaults live in the Settings values (no hidden record)");

    // N. The Settings dialog shows them under "Defaults for new chats", and changing them there changes the next new chat.
    const settingsFrame = () => win.webContents.mainFrame.frames.find(item => item.url.endsWith("settings.html"));
    const inFrame = async <T>(body: string): Promise<T> => { const frame = settingsFrame(); if (!frame) throw new Error("Sessions smoke: the settings frame is not there"); return frame.executeJavaScript(`(async () => { ${HELPERS}\n${body}\n})()`) as Promise<T>; };
    const windowsAtStart = windows();
    check(await run<boolean>("document.querySelector('[data-dk=\"settings\"]').click(); return !!(await until(() => document.querySelector('[role=\"dialog\"][aria-label=\"Settings\"] iframe')));"), "Settings did not open");
    await until("the Defaults card", async () => settingsFrame() && (await inFrame<boolean>("return !!document.querySelector('.new-chat-defaults');").catch(() => false)));
    const personaInCard = () => inFrame<string>("const t = document.querySelector('.new-chat-defaults [aria-label=\"Default persona\"]'); return t ? t.textContent : '';").catch(() => "");
    await until("the card to show the composer persona", async () => /Code Mentor/.test(await personaInCard()), 12000).catch(async () => { throw new Error(`Sessions smoke: the Defaults card should show the persona picked in the composer, shows "${await personaInCard()}"`); });
    const cardText = await inFrame<string>("return document.querySelector('.new-chat-defaults').innerText;");
    check(/Defaults for new chats/.test(cardText) && /saved here/.test(cardText), `the Defaults card is missing its heading: ${cardText.slice(0, 120)}`);
    check(/Computer use for new chats/.test(cardText), "the Defaults card should offer Computer use for new chats on the desktop");
    await wait(1800); await shot("15-settings-defaults");
    const pickInSettings = (label: string, option: string) => inFrame<boolean>(`
      const trigger = await until(() => document.querySelector('.new-chat-defaults [aria-label=${JSON.stringify(label)}]'));
      if (!trigger) return false; trigger.click(); await wait(250);
      const item = [...document.querySelectorAll('[role="option"]')].find(o => o.textContent.trim().startsWith(${JSON.stringify(option)}));
      if (!item) return false; item.click(); await wait(300); return true;`);
    check(await pickInSettings("Default persona", "Cybersecurity Researcher"), "could not change the default persona in Settings");
    await run("document.querySelector('button[aria-label=\"Close settings\"]').click(); await wait(400);");
    const viaSettings = await fresh();
    check(viaSettings.state.personaId === "cybersecurity", `a persona changed in Settings should reach the next new chat, got ${viaSettings.state.personaId}`);
    // ...and back, from the composer: the open Settings card follows the composer.
    check(await run<boolean>("document.querySelector('[data-dk=\"settings\"]').click(); return !!(await until(() => document.querySelector('[role=\"dialog\"][aria-label=\"Settings\"] iframe')));"), "Settings did not reopen");
    await until("the Defaults card (2)", async () => settingsFrame() && (await inFrame<boolean>("return !!document.querySelector('.new-chat-defaults');").catch(() => false)));
    check(/Cybersecurity Researcher/.test(await inFrame<string>("return document.querySelector('.new-chat-defaults [aria-label=\"Default persona\"]').textContent;")), "the Defaults card should show the persona set in Settings");
    hooks.post({ type: "setPersona", personaId: "teacher" });
    await until("the card to follow the composer", async () => /Code Mentor/.test(await inFrame<string>("return document.querySelector('.new-chat-defaults [aria-label=\"Default persona\"]').textContent;").catch(() => "")), 8000);
    await run("document.querySelector('button[aria-label=\"Close settings\"]').click(); await wait(400);");
    check(windows() === windowsAtStart, "Settings opened a window");
    await fresh();
    steps.push("Settings > Defaults for new chats shows and drives the defaults");

    // O. Item 2: choosing No folder always starts a fresh chat (the no-folder store remembers an old started chat as its last one).
    const listOf = (): { list: Array<{ id: string; title: string; updatedAt: number; pinOrder?: number }>; groupOrder?: string[] } | undefined => {
      for (let index = hooks.messages.length - 1; index >= 0; index--) { const message = hooks.messages[index] as { type?: string }; if (message?.type === "conversations") return message as never; }
      return undefined;
    };
    await open(convC);
    for (const attempt of [1, 2]) {
      const mark = hooks.messages.length;
      await run("await window.desktop.closeWorkspace(); return true;");
      const fresher = await until(`a fresh chat after No folder (${attempt})`, () => { for (let index = hooks.messages.length - 1; index >= mark; index--) { const m = hooks.messages[index] as { type?: string; activeId?: string }; if (m?.type === "initialState") return m; } return undefined; });
      check(fresher.activeId === undefined, `No folder must start a new chat, it opened ${fresher.activeId}`);
      const view = await until("the new-chat state", () => { const v = last(undefined); return v && !v.state.started ? v : undefined; });
      check(!view.state.started, "No folder should show an unsent chat");
      check(listOf()?.list.some(item => item.id === convC), "the old no-folder chat must stay listed");
    }
    const reopened = await open(convC);
    check(reopened.state.started, "a click on the old chat row still opens exactly that chat");
    steps.push("No folder opens a fresh chat every time, the old one stays reachable");

    // P. Item 9: rename from the row (double click), from the title row, empty = reset; typed titles survive new messages.
    const titleOf = (id: string) => listOf()?.list.find(item => item.id === id)?.title;
    const stampOf = (id: string) => listOf()?.list.find(item => item.id === id)?.updatedAt;
    const original = await until("conv1 title", () => titleOf(conv1));
    const stamp1 = stampOf(conv1);
    const typeInto = (selector: string, value: string) => `
      const input = await until(() => document.querySelector(${JSON.stringify(selector)}));
      if (!input) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await wait(150); return true;`;
    const renameRow = (id: string, value: string) => run<boolean>(`
      const wrap = await until(() => document.querySelector('[data-conversation-id=${JSON.stringify(id)}]'));
      if (!wrap) return false;
      wrap.querySelector('.dk-thread').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      ${typeInto(".dk-thread-rename", value)}`);
    check(await renameRow(conv1, "  Renamed   by smoke "), "could not rename from the row");
    await until("the row rename in the list", () => titleOf(conv1) === "Renamed by smoke");
    check(stampOf(conv1) === stamp1, "renaming must not change the recency stamp");
    await wait(700); await shot("16-renamed-row");
    await open(conv1);
    check(await click(".dk-title-edit"), "could not open the title editor");
    check(await run<boolean>(typeInto(".dk-title-input", "Renamed from the title row")), "could not type into the title editor");
    await until("the title row rename in the list", () => titleOf(conv1) === "Renamed from the title row");
    const titleShown = await run<string>("return document.querySelector('.dk-title').textContent;");
    check(titleShown === "Renamed from the title row", `the title row should show the new title, got ${titleShown}`);
    await send("hello after rename");
    await wait(900);
    check(titleOf(conv1) === "Renamed from the title row", `a typed title must survive new messages, got ${titleOf(conv1)}`);
    check(stampOf(conv1)! >= stamp1!, "the chat itself still moves up when used");
    check(await renameRow(conv1, "Renamed by smoke"), "could not rename again");
    await until("the final name", () => titleOf(conv1) === "Renamed by smoke");
    const renamedTitle = titleOf(conv1)!;
    check(await run<boolean>(`
      const wrap = document.querySelector('[data-conversation-id=${JSON.stringify(conv2)}]'); if (!wrap) return false;
      wrap.querySelector('.dk-thread').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      ${typeInto(".dk-thread-rename", "Temp name")}`), "could not rename conv2");
    await until("temp name", () => titleOf(conv2) === "Temp name");
    check(await run<boolean>(`
      const wrap = document.querySelector('[data-conversation-id=${JSON.stringify(conv2)}]');
      wrap.querySelector('.dk-thread').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      ${typeInto(".dk-thread-rename", "")}`), "could not reset the title");
    await until("the automatic title back", () => titleOf(conv2) && titleOf(conv2) !== "Temp name");
    check(/hello three/.test(titleOf(conv2)!), `an empty title should reset to the title of the first message, got ${titleOf(conv2)}`);
    steps.push("rename from the row and the title row, reset, survives new messages");

    // Q. Item 19: pinned chats reorder by drag and drop and with Alt+Arrow; the order is stored with the sessions.
    for (const id of [conv1, conv2, conv3]) { hooks.post({ type: "pinConversation", id, pinned: true }); await wait(60); }
    const pinnedIds = () => run<string[]>("return [...document.querySelectorAll('section[aria-label=\"Pinned\"] .dk-thread-wrap')].map(w => w.getAttribute('data-conversation-id'));");
    await until("three pinned rows", async () => (await pinnedIds()).length === 3);
    check(JSON.stringify(await pinnedIds()) === JSON.stringify([conv3, conv2, conv1]), `fresh pins should show newest first: ${JSON.stringify(await pinnedIds())}`);
    const drag = (fromId: string, toId: string, position: "before" | "after", release = true) => run<boolean>(`
      const dt = new DataTransfer();
      const fire = (type, el, y) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
      const from = document.querySelector('[data-conversation-id=${JSON.stringify(fromId)}]'), to = document.querySelector('[data-conversation-id=${JSON.stringify(toId)}]');
      if (!from || !to || from.getAttribute('draggable') !== 'true') return false;
      const r = to.getBoundingClientRect();
      const y = ${position === "before"} ? r.top + 1 : r.bottom - 1;
      fire('dragstart', from, 0); await wait(150); fire('dragover', to, y);
      await wait(150); window.__dropIndicator = to.className;
      if (${release}) { fire('drop', to, y); fire('dragend', from, 0); }
      await wait(250); return true;`);
    check(await drag(conv1, conv3, "before", false), "could not start dragging a pinned row");
    check(await run<boolean>("return /dk-drop-before/.test(window.__dropIndicator || '');"), `the drop indicator should be shown while hovering (class: ${await run<string>("return String(window.__dropIndicator);")})`);
    await wait(400);
    check(await run<boolean>("return [...document.querySelectorAll('[data-flip-kind=\"pin\"]')].some(el => el.style.getPropertyValue('--dk-shift') !== '' && el.style.getPropertyValue('--dk-shift') !== '0px');"), "rows should slide (--dk-shift) to make room while dragging");
    check(await run<boolean>("const el = document.querySelector('.dk-thread-wrap[draggable=\"true\"]'); return !!el && getComputedStyle(el).cursor !== 'grab' && getComputedStyle(el).cursor !== 'grabbing';"), "pinned rows must not show the grab cursor");
    await shot("17-drag-indicator");
    await run(`document.querySelector('[data-conversation-id=${JSON.stringify(conv1)}]').dispatchEvent(new DragEvent('dragend', { bubbles: true })); await wait(150);`);
    check(await drag(conv1, conv3, "before"), "could not drag a pinned row");
    await until("the dragged order", async () => JSON.stringify(await pinnedIds()) === JSON.stringify([conv1, conv3, conv2]));
    await until("the order stored with the sessions", () => { const l = listOf()?.list; return l && l.find(i => i.id === conv1)?.pinOrder === 0 && l.find(i => i.id === conv3)?.pinOrder === 1 && l.find(i => i.id === conv2)?.pinOrder === 2; });
    check(await run<boolean>(`
      const row = document.querySelector('[data-conversation-id=${JSON.stringify(conv1)}]');
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true })); await wait(300); return true;`), "Alt+Arrow failed");
    await until("the keyboard order", async () => JSON.stringify(await pinnedIds()) === JSON.stringify([conv3, conv1, conv2]));
    await wait(500); await shot("18-pinned-reordered");
    steps.push("pinned chats: drag and drop, drop indicator, Alt+Arrow, stored pinOrder");

    // R. Folder groups reorder; Pinned stays first and cannot be a drop target.
    const groupLabels = () => run<string[]>("return [...document.querySelectorAll('.dk-threads > section.dk-group')].map(s => s.getAttribute('aria-label'));");
    const labelsBefore = await groupLabels();
    check(labelsBefore[0] === "Pinned", `Pinned must be the first group: ${JSON.stringify(labelsBefore)}`);
    const folderLabelsNow = labelsBefore.slice(1);
    if (folderLabelsNow.length >= 3) {
      const dragGroup = (fromLabel: string, toLabel: string, y: "top" | "bottom") => run<boolean>(`
        const dt = new DataTransfer();
        const fire = (type, el, py) => { const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientY: py }); el.dispatchEvent(ev); return ev; };
        const sec = label => [...document.querySelectorAll('.dk-threads > section.dk-group')].find(s => s.getAttribute('aria-label') === label);
        const from = sec(${JSON.stringify(fromLabel)}), to = sec(${JSON.stringify(toLabel)});
        if (!from || !to) return false;
        const head = from.querySelector('.dk-folder-head'); if (!head || head.getAttribute('draggable') !== 'true') return false;
        const target = to.querySelector('.dk-folder-head') || to; const r = target.getBoundingClientRect();
        fire('dragstart', head, 0);
        const over = fire('dragover', to, ${y === "top"} ? r.top + 1 : r.bottom - 1);
        const accepted = over.defaultPrevented;
        if (accepted) fire('drop', to, ${y === "top"} ? r.top + 1 : r.bottom - 1);
        fire('dragend', head, 0); await wait(300); return accepted;`);
      check(await dragGroup(folderLabelsNow[folderLabelsNow.length - 1], "Pinned", "top") === false, "Pinned must not accept a folder drop");
      check(JSON.stringify(await groupLabels()) === JSON.stringify(labelsBefore), "dropping on Pinned must not move anything");
      check(await dragGroup(folderLabelsNow[folderLabelsNow.length - 1], folderLabelsNow[0], "top"), "could not drag the last folder to the top");
      const expected = ["Pinned", folderLabelsNow[folderLabelsNow.length - 1], ...folderLabelsNow.slice(0, -1)];
      await until("the dragged folder order", async () => JSON.stringify(await groupLabels()) === JSON.stringify(expected));
      await until("the folder order stored on the host", () => (listOf()?.groupOrder?.length ?? 0) >= 3);
      check(!(listOf()?.groupOrder ?? []).includes("pinned"), "the stored order must never contain Pinned");
      await wait(500); await shot("19-groups-reordered");
      steps.push(`folder groups: dragged ${folderLabelsNow[folderLabelsNow.length - 1]} to the top, Pinned stayed first`);
    } else steps.push(`folder groups: skipped (only ${folderLabelsNow.length} folder groups)`);
    const groupsAtEnd = await groupLabels();
    check(windows() === windowsAtStart, "reordering opened a window");

    await fs.writeFile(statePath, JSON.stringify({ conv1, conv2, conv3, modelA, modelB, convP, convK, convC, renamedTitle, pinned: [conv3, conv1, conv2], groups: groupsAtEnd }));
    return { phase: 1, steps, conversations: [conv1, conv2, conv3, convP, convK, convC], requests: chatRequests().length };
  }

  // Phase 2: a fresh process on the same data root.
  const saved = JSON.parse(await fs.readFile(statePath, "utf8")) as { conv1: string; conv2: string; conv3: string; modelA: string; modelB: string; convP: string; convK: string; convC: string; renamedTitle: string; pinned: string[]; groups: string[] };
  await until("initial state", () => lastAny());
  const fresh2 = await fresh();
  check(fresh2.state.computer.enabled && fresh2.state.computer.approval === "new-apps" && fresh2.state.agentApproval === "custom" && fresh2.state.model === saved.modelB, `defaults lost across restart: ${JSON.stringify(fresh2.state)}`);
  check(fresh2.state.personaId === "teacher" && fresh2.state.agentRules.shell.mode === "deny" && fresh2.state.computer.custom.maxActionsPerRun === 7, `persona / Custom rule defaults lost across restart: ${JSON.stringify([fresh2.state.personaId, fresh2.state.agentRules.shell, fresh2.state.computer.custom.maxActionsPerRun])}`);
  check(await chipOn(), "chip should be on from the stored default after restart");
  await shot("10-restart-new");
  steps.push("defaults survive restart");
  const c1 = await open(saved.conv1);
  check(!c1.state.computer.enabled && c1.state.model === saved.modelA && c1.state.agentApproval === "review", `conv1 not restored after restart: ${JSON.stringify(c1.state)}`);
  const c2 = await open(saved.conv2);
  check(!c2.state.computer.enabled, "conv2 should still have computer use off");
  const c3 = await open(saved.conv3);
  check(c3.state.computer.enabled && c3.state.computer.approval === "full", `conv3 should keep its Full access: ${JSON.stringify(c3.state.computer)}`);
  await shot("11-restart-conv3");
  steps.push("sessions restore their own state after restart");
  const cp = await open(saved.convP);
  check(cp.state.personaId === "cybersecurity", `persona not restored after restart: ${cp.state.personaId}`);
  const ck = await open(saved.convK);
  check(ck.state.agentRulesCustomised && ck.state.agentRules.shell.mode === "allow" && ck.state.approvalPolicy.shell.mode === "allow", `agent Custom rules not restored: ${JSON.stringify(ck.state.agentRules.shell)}`);
  const cc = await open(saved.convC);
  check(cc.state.computer.approval === "custom" && cc.state.computer.customised && cc.state.computer.custom.maxActionsPerRun === 11, `computer Custom rules not restored: ${JSON.stringify(cc.state.computer.custom)}`);
  const restartRun = await send("after restart custom");
  check(/At most 11 actions per run/.test(restartRun.system), "restored session must run with its stored computer rules");
  await fresh();
  const newRun = await send("after restart new session");
  check(/patient, encouraging code mentor/.test(newRun.system) && /At most 7 actions per run/.test(newRun.system) && newRun.tools.includes("Computer"), "a new session after restart must start with the stored persona and Custom rules");
  steps.push("persona and Custom rules survive restart, request body reflects them");

  // Restart: renamed title, pinned order and folder group order come back from the data root.
  await until("the sidebar rows", () => run<boolean>("return document.querySelectorAll('.dk-thread-wrap').length > 0;"));
  const titleNow = await until("the renamed title", () => run<string>(`const row = document.querySelector('[data-conversation-id=${JSON.stringify(saved.conv1)}] .dk-thread-title'); return row ? row.textContent : '';`));
  check(titleNow === saved.renamedTitle, `the renamed title should survive a restart, got "${titleNow}"`);
  const pinnedNow = await run<string[]>("return [...document.querySelectorAll('section[aria-label=\"Pinned\"] .dk-thread-wrap')].map(w => w.getAttribute('data-conversation-id'));");
  check(JSON.stringify(pinnedNow) === JSON.stringify(saved.pinned), `the pinned order should survive a restart: ${JSON.stringify(pinnedNow)} vs ${JSON.stringify(saved.pinned)}`);
  const groupsNow = await run<string[]>("return [...document.querySelectorAll('.dk-threads > section.dk-group')].map(s => s.getAttribute('aria-label'));");
  check(JSON.stringify(groupsNow) === JSON.stringify(saved.groups), `the folder group order should survive a restart: ${JSON.stringify(groupsNow)} vs ${JSON.stringify(saved.groups)}`);
  check(windows() === 1, `expected one window, got ${windows()}`);
  await shot("12-restart-order");
  steps.push("renamed title, pinned order and folder order survive restart");
  return { phase: 2, steps };
}
