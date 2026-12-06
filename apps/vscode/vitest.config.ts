/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { defineConfig } from "vitest/config";
import * as path from "node:path";

const hostContract = path.resolve(__dirname, "../../packages/host/index.js");
// Node 25+ ships Web Storage on by default: without --localstorage-file its global `localStorage` is undefined,
// and it shadows the one jsdom provides, so the UI's jsdom tests that touch storage fail. Turn Node's off where it exists.
const noNodeWebStorage = process.allowedNodeEnvironmentFlags.has("--no-experimental-webstorage") ? ["--no-experimental-webstorage"] : [];
export default defineConfig({
  resolve: { alias: { "@opencursor/host": hostContract, vscode: hostContract } },
  test: {
    include: ["src/**/*.test.ts", "../../packages/core/src/**/*.test.ts", "../../packages/ui/src/**/*.test.tsx"],
    exclude: ["src/test/**"],
    globals: true,
    environment: "node",
    // ~270 files run in parallel and many cases spawn git/node children or write temp trees: on a loaded Windows machine a case that takes
    // 1-2 s alone can pass the 5 s default, and a timed-out case leaves work running that corrupts the next one (shared mocks, ENOTEMPTY on cleanup).
    testTimeout: 30_000,
    hookTimeout: 30_000,
    execArgv: noNodeWebStorage,
  },
});
