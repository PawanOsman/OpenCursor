/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
// Match a credential body, not a bare prefix in documentation or a regex.
const credential = /\b(?:sk-|tp-|vbk_)[A-Za-z0-9_-]{20,}|\bBearer\s+[A-Za-z0-9._~+/-]{20,}|\bAIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])|GOCSPX-[A-Za-z0-9_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bxox[abp]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
// A line carrying this marker is skipped: vendor installed-app client secrets (public by design) and the smoke-test certificate.
const allowlisted = "secret-scan: public-client";
let failed = false;
for (const file of new Set(files)) {
  // Working-tree deletions still appear in the index until staged.
  if (!existsSync(file)) continue;
  if (/(?:^|\/)[^/]*\.env(?:\.[^/]+)?$/.test(file) && !file.endsWith(".env.example")) {
    console.error(`${file}: committed environment file`);
    failed = true;
  }
  if (!/^(?:apps|packages)\/.*\.(?:tsx?|m?js|cjs|json)$/.test(file) || /(?:^|\/)(?:node_modules|dist)\//.test(file)) continue;
  // Test fixtures may deliberately contain credential-shaped sample values.
  if (/(?:^|\/)(?:__tests__|tests?)\//.test(file) || /\.(?:test|spec)\.(?:tsx?|m?js|cjs)$/.test(file)) continue;
  // Smoke-test fixtures (e.g. apps/desktop/src/browserSmokeCert.ts holds a throwaway certificate key).
  if (/Smoke[^/]*$/.test(file)) continue;
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!credential.test(lines[i]) || lines[i].includes(allowlisted)) continue;
    // Never print the matching value into CI logs.
    console.error(`${file}:${i + 1}: potential credential`);
    failed = true;
  }
}
if (failed) process.exitCode = 1;
else console.log("Security scan passed.");
