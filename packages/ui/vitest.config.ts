/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { defineConfig } from "vitest/config";

// Node 25+ ships Web Storage on by default: without --localstorage-file its global `localStorage` is undefined,
// and it shadows the one jsdom provides, so jsdom tests that touch storage fail. Turn Node's off where it exists.
const noNodeWebStorage = process.allowedNodeEnvironmentFlags.has("--no-experimental-webstorage") ? ["--no-experimental-webstorage"] : [];

export default defineConfig({ test: { execArgv: noNodeWebStorage } });
