/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Lazy loader for heavy optional native runtime deps (wreq-js). They are not
// bundled, so the extension stays small and platform-neutral; on first use the
// pinned package graph (exact versions, sha512 integrity, listed in
// runtimeManifest.ts) is installed by the runtime installer and imported from there.

// The host bundle is CJS, where esbuild rewrites import() to require(), which
// cannot load file:// URLs or ESM-only packages. Keep a native dynamic import.
const nativeImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<Record<string, unknown>>;
let importModule = nativeImport;
/** Unit tests run under a module runner where a function built with `new Function` cannot import; they supply their own importer. */
export function setImporterForTests(importer?: (specifier: string) => Promise<Record<string, unknown>>): void { importModule = importer ?? nativeImport; }

async function load(pkg: string): Promise<Record<string, unknown>> {
  // Loaded on first use: runtimeDeps needs a host adapter, which not every importer of this module has set up.
  const { resolveRuntimeDepEntry } = await import("../../../../runtimeDeps.js");
  // Rejects a package that is not pinned in the manifest; never falls back to a bare specifier or `npm install`.
  return importModule(await resolveRuntimeDepEntry(pkg));
}

const inflight = new Map<string, Promise<Record<string, unknown>>>();

export function loadRuntimeDep(pkg: string): Promise<Record<string, unknown>> {
  let pending = inflight.get(pkg);
  if (!pending) {
    pending = load(pkg).finally(() => inflight.delete(pkg));
    inflight.set(pkg, pending);
  }
  return pending;
}
