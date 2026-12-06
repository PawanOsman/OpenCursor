<!--
Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>

This file is part of OpenCursor, AI coding agent chat inside VS Code.
https://github.com/PawanOsman/OpenCursor

Licensed under the MIT License. See LICENSE file in the project root.
-->

# Contributing to OpenCursor

Bug reports, fixes and documentation improvements are welcome. [Open an issue](https://github.com/PawanOsman/OpenCursor/issues) with steps to reproduce, your VS Code or desktop app version and the relevant provider or runtime. Remove credentials and private workspace content from logs and screenshots.

## Development setup

Requirements: Node.js 22, pnpm (version pinned in `package.json`), Git. VS Code 1.96 or newer for the extension; Windows for the desktop app.

```bash
git clone https://github.com/PawanOsman/OpenCursor.git
cd OpenCursor
pnpm install --frozen-lockfile
```

## Running each app

- **VS Code extension:** `pnpm build` (or `pnpm watch`), then open the repo in VS Code and press `F5` to start the Extension Development Host. `pnpm vsix` builds an installable package.
- **Desktop app:** `pnpm desktop` builds and launches it. `pnpm desktop:portable` keeps data beside the app, `pnpm desktop:admin` launches elevated.
- **UI preview without a host:** from `apps/vscode`, run `pnpm run preview:ui` after compiling and open `http://127.0.0.1:4173`. It renders the real chat and settings UI with sample data.

## Repository layout

`apps/vscode`, `apps/desktop`, `packages/core` (agent and host-independent logic), `packages/ui` (React UI shared by both apps). Put logic in `packages/core` and UI in `packages/ui` where possible so both apps get it.

## Code style

- Every source file starts with the licence header used by the existing files (a block comment in `.ts`/`.tsx`/`.js`, an HTML comment in `.md`, `#` comments in `.yml`). Copy it from a neighbouring file for new files.
- Indentation is tabs in the extension and core sources; follow the surrounding file when you edit one that uses spaces.
- TypeScript is strict; `pnpm check-types` must pass. ESLint runs through `pnpm lint`.
- Comments explain why, not what. Keep changes scoped to the behaviour you are fixing.

## Tests

```bash
pnpm check-types
pnpm lint
pnpm test:unit
```

To run a subset, use `cd apps/vscode && npx vitest run <path-substring>`; this config also picks up the tests in `packages/core` and `packages/ui`. Add tests beside the code they cover (`Foo.tsx` with `Foo.test.tsx`; React tests start with `// @vitest-environment jsdom`). Desktop tests run with `pnpm --filter @opencursor/desktop run test:unit`; the `test:smoke*` scripts there launch the real app. The browser suite is separate (`pnpm run test:browser` in `apps/vscode`).

## Pull request checklist

- [ ] The change is focused, and the description says what changed and why.
- [ ] `pnpm check-types`, `pnpm lint` and `pnpm test:unit` pass.
- [ ] New behaviour has tests; a bug fix has a test that fails without it.
- [ ] Interface changes include screenshots (light and dark if styling changed) and keyboard and screen-reader behaviour was considered.
- [ ] No secrets, tokens or personal data in code, tests, logs or screenshots (CI runs a secret scan).
- [ ] User-visible changes are noted under `Unreleased` in `apps/vscode/CHANGELOG.md`.
- [ ] Package versions are unchanged unless you are preparing a release.
