/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Accessibility tree -> compact YAML-like snapshot with stable element refs (pure; input is CDP Accessibility.getFullAXTree nodes).

export interface AxValue { value?: unknown }
export interface AxNode {
  nodeId: string; ignored?: boolean; role?: AxValue; name?: AxValue; value?: AxValue; description?: AxValue;
  properties?: { name: string; value: AxValue }[]; childIds?: string[]; parentId?: string; backendDOMNodeId?: number; frameId?: string;
}

export interface RefInfo { ref: string; backendNodeId: number; role: string; name: string; frameId?: string }
export interface SnapshotOptions {
  /** Returns the ref for a DOM node (same node -> same ref). Frame refs use the `f` prefix. */
  alloc(backendNodeId: number, kind: "element" | "frame"): string;
  maxChars?: number;
  depth?: number;
  /** Render only the subtree of this DOM node. */
  scope?: number;
  /** Extra children for iframe nodes (backendDOMNodeId -> AX nodes of the child document). */
  frames?: Map<number, AxNode[]>;
}
export interface SnapshotResult { lines: string[]; text: string; refs: RefInfo[]; truncated: boolean; nodeCount: number }

const PASS_THROUGH = new Set(["generic", "none", "presentation", "GenericContainer", "RootWebArea", "WebArea", "Section", "Ignored", "LayoutTable", "LayoutTableRow", "LayoutTableCell", "Pre", "Div", "Unknown"]);
const SKIP = new Set(["InlineTextBox", "LineBreak", "ListMarker", "Canvas-noop"]);
const STATE_FLAGS = ["disabled", "checked", "expanded", "selected", "pressed", "required", "readonly", "invalid", "focused", "busy", "modal"] as const;
const SIBLING_COLLAPSE = 200;

const prop = (node: AxNode, name: string): unknown => node.properties?.find(p => p.name === name)?.value?.value;
const clean = (text: unknown, max = 200): string => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const quote = (text: string): string => JSON.stringify(text);

/** Playwright-style role names (the AX tree already uses ARIA names; a few Chrome-specific ones are mapped). */
function roleOf(node: AxNode): string {
  const raw = clean(node.role?.value, 60);
  const map: Record<string, string> = { StaticText: "text", LabelText: "label", DescriptionList: "list", DescriptionListTerm: "term", DescriptionListDetail: "definition", Iframe: "iframe", IframePresentational: "iframe", ImageMap: "image", Image: "img", TextField: "textbox", SearchBox: "searchbox", PopUpButton: "combobox", ComboBoxSelect: "combobox", ComboBoxMenuButton: "combobox", ListBoxOption: "option", MenuListOption: "option", MenuListPopup: "listbox", DisclosureTriangle: "button", ToggleButton: "button", Paragraph: "paragraph", Time: "time", Abbr: "abbr" };
  return map[raw] ?? raw;
}

export function buildSnapshot(nodes: AxNode[], opts: SnapshotOptions): SnapshotResult {
  const byId = new Map<string, AxNode>();
  for (const n of nodes) byId.set(n.nodeId, n);
  const maxChars = opts.maxChars ?? 30_000;
  const maxDepth = opts.depth ?? 60;
  const lines: string[] = [];
  const refs: RefInfo[] = [];
  let size = 0, truncated = false, nodeCount = 0;

  const push = (line: string): boolean => {
    if (truncated) return false;
    if (size + line.length + 1 > maxChars) {
      truncated = true;
      lines.push(`[... truncated at ${maxChars} characters: snapshot a smaller part with ref=eN or a lower depth to see more]`);
      return false;
    }
    lines.push(line); size += line.length + 1; return true;
  };

  const children = (node: AxNode): AxNode[] => {
    const out: AxNode[] = [];
    for (const id of node.childIds ?? []) { const c = byId.get(id); if (c) out.push(c); }
    const inner = node.backendDOMNodeId !== undefined ? opts.frames?.get(node.backendDOMNodeId) : undefined;
    if (inner?.length) {
      const map = new Map(inner.map(n => [n.nodeId, n]));
      for (const n of inner) byId.set(n.nodeId, n);
      void map;
      const root = inner.find(n => !n.parentId) ?? inner[0];
      if (root) out.push(root);
    }
    return out;
  };

  const render = (node: AxNode, depth: number, indent: string, parentName: string): void => {
    if (truncated) return;
    nodeCount++;
    const role = roleOf(node);
    if (SKIP.has(role) || SKIP.has(clean(node.role?.value))) return;
    const name = clean(node.name?.value);
    if (node.ignored) { for (const c of children(node)) render(c, depth, indent, parentName); return; }

    if (role === "text") {
      if (!name) return;
      // Text that only repeats the accessible name of the control around it adds nothing.
      if (parentName && (parentName === name || parentName.includes(name))) return;
      push(`${indent}- text: ${quote(name)}`);
      return;
    }

    const passThrough = PASS_THROUGH.has(role) || !role || (role === "paragraph" && !name) ;
    if (passThrough && !(name && role !== "RootWebArea" && role !== "WebArea" && role !== "generic" && role !== "none")) {
      for (const c of groupSiblings(children(node))) render(c, depth, indent, parentName);
      return;
    }

    let line = `${indent}- ${role}`;
    if (name) line += ` ${quote(name)}`;
    const level = prop(node, "level");
    if (level !== undefined) line += ` [level=${level}]`;
    for (const flag of STATE_FLAGS) {
      const v = prop(node, flag);
      if (v === true || v === "true") line += ` [${flag}]`;
      else if (flag === "checked" && v === "mixed") line += " [checked=mixed]";
    }
    const isFrame = role === "iframe";
    let ref: string | undefined;
    if (node.backendDOMNodeId !== undefined) {
      ref = opts.alloc(node.backendDOMNodeId, isFrame ? "frame" : "element");
      line += ` [ref=${ref}]`;
      refs.push({ ref, backendNodeId: node.backendDOMNodeId, role, name, ...(node.frameId ? { frameId: node.frameId } : {}) });
    }
    const value = clean(node.value?.value, 300);
    const url = role === "link" ? clean(prop(node, "url"), 300) : "";
    const kids = depth >= maxDepth ? [] : groupSiblings(children(node));
    const onlyText = kids.length > 0 && kids.every(k => roleOf(k) === "text" || k.ignored || SKIP.has(roleOf(k)));
    const innerText = onlyText ? clean(kids.map(k => clean(k.name?.value)).join(" ")) : "";

    if (value && value !== name && (role === "textbox" || role === "searchbox" || role === "combobox" || role === "spinbutton" || role === "slider" || role === "option")) line += `: ${quote(value)}`;
    else if (innerText && !name) line += `: ${quote(innerText)}`;
    if (!push(line)) return;
    if (url) push(`${indent}  - /url: ${url}`);
    if (isFrame && !kids.length) { lines[lines.length - 1] += " [content not accessible]"; return; }
    if (depth >= maxDepth && (node.childIds?.length ?? 0) > 0) { push(`${indent}  - ... (depth limit: snapshot this ref for more)`); return; }
    if (onlyText && !name) return;
    for (const c of kids) render(c, depth + 1, indent + "  ", name || parentName);
  };

  /** Collapses a long run of same-role siblings: `... 37 more listitem`. */
  function groupSiblings(list: AxNode[]): AxNode[] {
    if (list.length <= SIBLING_COLLAPSE) return list;
    const counts = new Map<string, number>();
    const out: AxNode[] = [];
    let hidden = 0;
    const role = roleOf(list[0]);
    for (const n of list) {
      const r = roleOf(n);
      const c = (counts.get(r) ?? 0) + 1;
      counts.set(r, c);
      if (c <= SIBLING_COLLAPSE) out.push(n); else hidden++;
    }
    if (hidden) out.push({ nodeId: `collapsed-${hidden}`, role: { value: "text" }, name: { value: `... ${hidden} more ${role}` } });
    return out;
  }

  let roots: AxNode[];
  if (opts.scope !== undefined) {
    const found = nodes.find(n => n.backendDOMNodeId === opts.scope);
    roots = found ? [found] : [];
  } else {
    const root = nodes.find(n => !n.parentId && byId.has(n.nodeId)) ?? nodes[0];
    roots = root ? [root] : [];
  }
  for (const r of roots) render(r, 0, "", "");
  return { lines, text: lines.join("\n"), refs, truncated, nodeCount };
}

/**
 * Diff-aware view of a new snapshot: when most of the page is unchanged only the new lines are shown.
 * Returns the full text when there is no usable previous snapshot or when it would not save anything.
 */
export function diffSnapshot(previous: string[] | undefined, next: string[], maxChanged = 80): { text: string; diff: boolean } {
  if (!previous || next.length < 40) return { text: next.join("\n"), diff: false };
  const before = new Set(previous);
  const added = next.filter(l => !before.has(l));
  if (added.length === 0 && previous.length === next.length) return { text: "(page unchanged)", diff: true };
  if (added.length > maxChanged || added.length > next.length * 0.6) return { text: next.join("\n"), diff: false };
  const nowSet = new Set(next);
  const removed = previous.filter(l => !nowSet.has(l)).length;
  return { text: `[snapshot diff: ${next.length - added.length} unchanged lines hidden, ${removed} removed; new or changed lines below. Call snapshot for the full tree]\n${added.join("\n")}`, diff: true };
}
