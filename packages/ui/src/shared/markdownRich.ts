/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * Typesets the rich parts of mounted markdown: math (KaTeX) and Mermaid diagrams. The markdown pipeline only
 * leaves placeholders (.md-math, pre.md-mermaid), so a failure here just leaves the readable source in place.
 * Both libraries are large, so they load on first use (as separate lazy-*.js bundles in the webview builds).
 */

const MAX_MATH = 20_000;
const MAX_DIAGRAM = 50_000;

/** Replaced by true in the webview builds, where Mermaid and KaTeX ship as separate files (lazy-*.js) instead of inside the main bundle. */
declare const __OC_LAZY_VENDOR__: boolean | undefined;

/**
 * Inject a vendor bundle on demand. The page names the file in a data attribute of #root (a webview resource URI in
 * VS Code, a sibling file on desktop). VS Code's CSP only runs scripts that carry the page's nonce, so the new tag copies it
 * from the script that loaded this bundle.
 */
function loadVendorScript<T>(name: "mermaid" | "katex"): Promise<T> {
  const globalName = name === "mermaid" ? "__ocMermaid" : "__ocKatex";
  const existing = (window as unknown as Record<string, { default: T } | undefined>)[globalName];
  if (existing) return Promise.resolve(existing.default);
  const root = document.getElementById("root");
  const src = root?.dataset[name === "mermaid" ? "lazyMermaid" : "lazyKatex"];
  if (!src) return Promise.reject(new Error(`${name} bundle location is not configured`));
  const css = name === "katex" ? root?.dataset.lazyKatexCss : undefined;
  // Formulas must not render before their stylesheet applies (the MathML copy would show beside the HTML one).
  let styled: Promise<void> = Promise.resolve();
  if (css && !document.querySelector(`link[data-oc-lazy="${name}"]`)) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = css;
    link.dataset.ocLazy = name;
    styled = new Promise<void>((done) => {
      const timer = setTimeout(done, 3000);
      link.onload = () => { clearTimeout(timer); done(); };
      link.onerror = () => { clearTimeout(timer); link.remove(); done(); };
    });
    document.head.append(link);
  }
  return new Promise<T>((resolve, reject) => {
    const script = document.createElement("script");
    const nonce = Array.from(document.scripts).map((tag) => tag.nonce).find(Boolean);
    if (nonce) script.nonce = nonce;
    script.src = src;
    script.onload = () => {
      const loaded = (window as unknown as Record<string, { default: T } | undefined>)[globalName];
      if (loaded) void styled.then(() => resolve(loaded.default)); else reject(new Error(`${name} bundle did not initialise`));
    };
    script.onerror = () => { script.remove(); reject(new Error(`${name} bundle failed to load`)); };
    document.head.append(script);
  });
}

type Katex = typeof import("katex").default;
let katexLoad: Promise<Katex> | undefined;
function loadKatex(): Promise<Katex> {
  if (typeof __OC_LAZY_VENDOR__ !== "undefined" && __OC_LAZY_VENDOR__) {
    katexLoad ??= loadVendorScript<Katex>("katex").catch((error) => { katexLoad = undefined; throw error; });
  } else {
    katexLoad ??= import("katex").then((module) => module.default);
  }
  return katexLoad;
}

type Mermaid = typeof import("mermaid").default;
let mermaidLoad: Promise<Mermaid> | undefined;
function loadMermaid(): Promise<Mermaid> {
  if (typeof __OC_LAZY_VENDOR__ !== "undefined" && __OC_LAZY_VENDOR__) {
    mermaidLoad ??= loadVendorScript<Mermaid>("mermaid").catch((error) => { mermaidLoad = undefined; throw error; });
  } else {
    mermaidLoad ??= import("mermaid").then((module) => module.default);
  }
  return mermaidLoad;
}

function isDark(): boolean {
  const list = document.body.classList;
  return list.contains("vscode-dark") || (list.contains("vscode-high-contrast") && !list.contains("vscode-high-contrast-light"));
}

async function typesetMath(elements: HTMLElement[]): Promise<void> {
  let katex: Katex;
  try { katex = await loadKatex(); } catch { return; }
  for (const element of elements) {
    if (!element.isConnected || element.dataset.rendered) continue;
    const tex = element.textContent ?? "";
    if (!tex || tex.length > MAX_MATH) continue;
    try {
      const display = element.classList.contains("md-math-block") || element.classList.contains("md-math-display");
      const html = katex.renderToString(tex, { displayMode: display, throwOnError: false, trust: false, strict: "ignore", output: "htmlAndMathml" });
      element.innerHTML = html;
      element.dataset.rendered = "1";
      element.title = tex;
    } catch { /* leave the TeX source as it is */ }
  }
}

const diagrams = new Map<string, string>();
const DIAGRAM_CACHE = 40;
let diagramId = 0;

async function drawDiagram(source: string): Promise<string> {
  const dark = isDark();
  const key = (dark ? "d" : "l") + source;
  const hit = diagrams.get(key);
  if (hit !== undefined) return hit;
  const mermaid = await loadMermaid();
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: dark ? "dark" : "default",
    fontFamily: getComputedStyle(document.body).fontFamily || "sans-serif",
  });
  const id = `md-diagram-${++diagramId}`;
  try {
    const { svg } = await mermaid.render(id, source);
    diagrams.set(key, svg);
    if (diagrams.size > DIAGRAM_CACHE) diagrams.delete(diagrams.keys().next().value as string);
    return svg;
  } finally {
    // A failed render leaves its scratch element behind.
    document.getElementById("d" + id)?.remove();
    document.getElementById(id)?.remove();
  }
}

async function typesetDiagram(pre: HTMLElement): Promise<void> {
  if (pre.dataset.rendered) return;
  const source = pre.querySelector("code")?.textContent ?? "";
  if (!source.trim() || source.length > MAX_DIAGRAM) return;
  pre.dataset.rendered = "pending";
  try {
    const svg = await drawDiagram(source);
    if (!pre.isConnected) return;
    const figure = document.createElement("div");
    figure.className = "md-diagram";
    figure.innerHTML = svg;
    pre.append(figure);
    pre.dataset.rendered = "done";
  } catch (error) {
    pre.dataset.rendered = "error";
    pre.title = "This diagram could not be drawn: " + String((error as Error)?.message ?? error).split("\n")[0].slice(0, 200);
  }
}

/** Typeset the math and diagrams inside freshly mounted nodes. Never throws; work finishes asynchronously. */
export function typesetRichContent(nodes: readonly ChildNode[]): void {
  const math: HTMLElement[] = [];
  const pres: HTMLElement[] = [];
  for (const node of nodes) {
    if (node.nodeType !== 1) continue;
    const element = node as HTMLElement;
    const collect = (selector: string, into: HTMLElement[]) => {
      if (element.matches(selector)) into.push(element);
      into.push(...Array.from(element.querySelectorAll<HTMLElement>(selector)));
    };
    collect(".md-math", math);
    collect("pre.md-mermaid", pres);
  }
  if (math.length) void typesetMath(math).catch(() => undefined);
  for (const pre of pres) void typesetDiagram(pre).catch(() => undefined);
}
