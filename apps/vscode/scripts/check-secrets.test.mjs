/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

const scanner = fileURLToPath(new URL("./check-secrets.mjs", import.meta.url));
const googleApiKey = "AIza" + "aB3_-".repeat(7);
function scan(files, afterStage = () => {}) {
  const cwd = mkdtempSync(join(tmpdir(), "ocursor-security-"));
  try {
    execFileSync("git", ["init", "--quiet"], { cwd });
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, name)), { recursive: true });
      writeFileSync(join(cwd, name), content);
    }
    execFileSync("git", ["add", "."], { cwd });
    afterStage(cwd);
    return spawnSync(process.execPath, [scanner], { cwd, encoding: "utf8" });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("accepts key-prefix assertions, ordinary task names, and an env example", () => {
  const result = scan({
    "packages/core/src/example.ts": 'const pattern = /^(sk-|tp-|vbk_)/; const name = "task-state"; key.startsWith("vbk_");',
    ".env.example": "API_KEY=your-key-here\n",
  });
  assert.equal(result.status, 0, result.stderr);
});

for (const prefix of ["sk-", "tp-", "vbk_", "Bearer "]) {
  test(`rejects a ${prefix.trim()} credential without logging it`, () => {
    const token = prefix + "aB3dE5fG7hI9jK1lM3nO5pQ7";
    const result = scan({ "packages/ui/src/example.tsx": `const key = "${token}";` });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /example\.tsx:1: potential credential/);
    assert.ok(!result.stderr.includes(token));
  });
}

test("rejects Google API keys in production sources without logging them", () => {
  const result = scan({
    "apps/vscode/src/google.ts": `\nconst key = "${googleApiKey}";`,
    "packages/ui/src/google.tsx": `const key = "${googleApiKey}";`,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /apps\/vscode\/src\/google\.ts:2: potential credential/);
  assert.match(result.stderr, /packages\/ui\/src\/google\.tsx:1: potential credential/);
  assert.ok(!result.stderr.includes(googleApiKey));
  assert.ok(!result.stdout.includes(googleApiKey));
});

test("accepts a bare Google API key prefix and an incomplete key", () => {
  const result = scan({
    "apps/vscode/src/google.ts": `const prefix = "AIza"; const incomplete = "${googleApiKey.slice(0, -1)}";`,
  });
  assert.equal(result.status, 0, result.stderr);
});

// Built from pieces so this file never contains a credential-shaped literal itself.
const vendorSecrets = {
  "Google OAuth client secret": "GOCSPX" + "-aB3dE5fG7hI9jK1lM3nO5pQ7",
  "GitHub token": "gh" + "p_aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY",
  "Slack token": "xox" + "b-1234567890-aB3dE5fG7h",
  "private key block": "-----BEGIN RSA PRIVATE " + "KEY-----",
};
for (const [name, value] of Object.entries(vendorSecrets)) {
  test(`rejects a ${name} in ts, json, mjs and cjs sources under apps and packages without logging it`, () => {
    const files = ["packages/core/src/a.ts", "apps/desktop/config.json", "apps/vscode/scripts/b.mjs", "apps/vscode/scripts/c.cjs"];
    const result = scan(Object.fromEntries(files.map(file => [file, `export const v = "${value}";`])));
    assert.equal(result.status, 1, result.stderr);
    for (const file of files) assert.ok(result.stderr.includes(`${file}:1: potential credential`), `${file} not reported`);
    assert.ok(!result.stderr.includes(value));
    assert.ok(!result.stdout.includes(value));
  });
}

test("skips only the line marked secret-scan: public-client", () => {
  const secret = vendorSecrets["Google OAuth client secret"];
  const marked = scan({ "packages/core/src/oauth.ts": `export const a = "${secret}"; // secret-scan: public-client\n` });
  assert.equal(marked.status, 0, marked.stderr);
  const mixed = scan({ "packages/core/src/oauth.ts": `export const a = "${secret}"; // secret-scan: public-client\nexport const b = "${secret}";\n` });
  assert.equal(mixed.status, 1);
  assert.match(mixed.stderr, /oauth\.ts:2: potential credential/);
  assert.doesNotMatch(mixed.stderr, /oauth\.ts:1:/);
});

test("ignores node_modules, dist, files outside apps and packages, non-source files and smoke-test fixtures", () => {
  const line = `export const key = "${"sk-" + "aB3dE5fG7hI9jK1lM3nO5pQ7"}";`;
  const pem = `export const SMOKE_KEY = \`${vendorSecrets["private key block"]}\`;`;
  const ignored = scan({
    "apps/desktop/node_modules/pkg/index.js": line, "packages/core/dist/out.js": line, "apps/vscode/dist/extension.js": line,
    "src/old.ts": line, "webview-ui/old.tsx": line, "tools/script.mjs": line, "apps/vscode/README.md": line,
    "apps/desktop/src/browserSmokeCert.ts": pem,
  });
  assert.equal(ignored.status, 0, ignored.stderr);
  const flagged = scan({ "apps/desktop/src/browserCert.ts": pem });
  assert.equal(flagged.status, 1);
});

test("skips test files and test directories containing sample credentials", () => {
  const sample = 'const key = "sk-' + 'aB3dE5fG7hI9jK1lM3nO5pQ7";' + `\nconst googleKey = "${googleApiKey}";`;
  const result = scan(Object.fromEntries([
    "apps/vscode/src/example.test.ts", "packages/ui/src/example.test.tsx",
    "apps/vscode/src/example.spec.ts", "packages/ui/src/example.spec.tsx",
    "apps/vscode/scripts/example.test.mjs", "packages/core/src/example.test.cjs",
    "apps/vscode/src/__tests__/fixture.ts", "apps/vscode/src/tests/fixture.ts", "packages/ui/test/fixture.tsx",
  ].map(file => [file, sample])));
  assert.equal(result.status, 0, result.stderr);
});

for (const filename of [".env", ".env.local", "nested/service.env", "nested/.env.production"]) {
  test(`rejects tracked ${filename}`, () => {
    const result = scan({ [filename]: "API_KEY=placeholder" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /committed environment file/);
  });
}


test("accepts unstaged deletions and scans new source files", () => {
  const deleted = scan({ "apps/vscode/src/deleted.ts": "export {};" }, cwd => rmSync(join(cwd, "apps/vscode/src/deleted.ts")));
  assert.equal(deleted.status, 0, deleted.stderr);
  const token = "sk-" + "aB3dE5fG7hI9jK1lM3nO5pQ7";
  const untracked = scan({ "apps/vscode/src/existing.ts": "export {};" }, cwd => writeFileSync(join(cwd, "apps/vscode/src/new.ts"), `const key = "${token}";`));
  assert.equal(untracked.status, 1);
  assert.match(untracked.stderr, /new\.ts:1: potential credential/);
  assert.ok(!untracked.stderr.includes(token));
});
