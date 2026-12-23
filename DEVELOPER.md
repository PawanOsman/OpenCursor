<!--
Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>

This file is part of OpenCursor, AI coding agent chat inside VS Code.
https://github.com/PawanOsman/OpenCursor

Licensed under the MIT License. See LICENSE file in the project root.
-->

# Developer guide

How the OpenCursor codebase is laid out and how to build, run, test and debug it. For how to submit a change, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Local setup

You need:

- **Node.js 22.** CI also runs on Node 20.
- **pnpm**, at the version pinned by `packageManager` in `package.json`. `corepack enable` picks it up.
- **Git.**
- **VS Code 1.96 or newer** to run the extension.
- **Windows** to run and package the desktop app.

```bash
git clone https://github.com/PawanOsman/OpenCursor.git
cd OpenCursor
pnpm install --frozen-lockfile
```

The install builds a few native dependencies (Electron, esbuild, ONNX runtime, sharp). The allowed set is listed in `pnpm-workspace.yaml`.

## Code structure

This is a pnpm monorepo with two apps on top of shared packages.

| Path | Package | What lives there |
| --- | --- | --- |
| `apps/vscode` | `ocursor` | The VS Code extension: entry points, esbuild config, runtime scripts, CHANGELOG. |
| `apps/desktop` | `@opencursor/desktop` | The Electron app: main process, preload, renderer, packaging and smoke scripts. |
| `packages/core` | `@opencursor/core` | Everything that does not depend on the host: the agent loop, tools, providers, stores. |
| `packages/ui` | `@opencursor/ui` | The React chat and settings UI, shared by both apps. |
| `packages/host` | `@opencursor/host` | The host interface `core` is written against. Each app supplies its own adapter at build time. |

Inside `packages/core/src`:

| Folder | Contents |
| --- | --- |
| `agent/` | The agent loop, the tools it can call, approval policy, provider protocols, computer use and the browser tool. |
| `context/` | Workspace context: rules, mentions, workspace paths. |
| `integrations/` | MCP client, plugins, git worktrees and other outside systems. |
| `remote/` | SSH and remote workspace support. |
| `stores/` | Persisted state: conversations, features and model options, new-chat defaults. |
| `shared/` | Types and helpers imported by both `core` and `ui`. |
| `ui/` | The host side of the UI: the sidebar and settings providers that answer messages from the React views. |
| `worker/` | The headless worker used for remote jobs. |

Inside `packages/ui/src`, `sidebar/` is the chat, `settings/` is the settings pages, and `shared/` holds components and styles used by both.

Two rules keep both apps working:

- Put logic in `packages/core` and interface code in `packages/ui`, so the extension and the desktop app both get it.
- `core` must not import `vscode` or Electron directly. It goes through `@opencursor/host`.

## Build and run

Run these from the repository root.

| Goal | Command |
| --- | --- |
| Build the extension | `pnpm build` |
| Rebuild on change | `pnpm watch` |
| Run the extension | open the repo in VS Code and press `F5` |
| Package the extension | `pnpm package`, or `pnpm vsix` for an installable `.vsix` in `apps/vscode` |
| Run the desktop app | `pnpm desktop` |
| Run it elevated or portable | `pnpm desktop:admin`, `pnpm desktop:portable` |
| Build the desktop bundle only | `pnpm build:desktop` |
| Windows unpacked build or installer | `pnpm package:desktop`, `pnpm dist:desktop` |
| Windows portable build | `pnpm package:desktop:portable`, `pnpm dist:desktop:portable` |

To look at the interface without a host, compile the extension, then from `apps/vscode` run `pnpm run preview:ui` and open `http://127.0.0.1:4173`. It serves the real chat and settings UI with sample data, and no provider or credential is used.

## Test and lint

```bash
pnpm check-types   # TypeScript for every package
pnpm lint          # ESLint
pnpm test:unit     # Vitest suites of every package
```

To run part of the suite, use the extension's config, which also covers `packages/core` and `packages/ui`:

```bash
cd apps/vscode
npx vitest run <path-substring>
```

Other suites:

| Suite | Where | Command |
| --- | --- | --- |
| Desktop unit tests | root | `pnpm --filter @opencursor/desktop run test:unit` |
| Desktop smoke tests (launch the real app) | `apps/desktop` | `pnpm run test:smoke`, and the other `test:smoke:*` scripts |
| Browser tool integration | `apps/vscode` | `pnpm run test:browser` |
| Production bundle smoke | `apps/vscode` | `pnpm run test:runtime` |
| Extension host tests | `apps/vscode` | `pnpm run test:host` |
| Headless worker smoke | `apps/vscode` | `pnpm run test:worker` |

Tests sit beside the code they cover (`Foo.tsx` with `Foo.test.tsx`). React tests start with `// @vitest-environment jsdom`.

## Environment variables

None are needed for normal development. These change where data goes or help with debugging:

| Variable | Effect |
| --- | --- |
| `OPENCURSOR_HOME` | Folder for user data such as plugins. Must be an absolute path. Defaults to `~/.opencursor`. |
| `OPENCURSOR_CONTENT_DIR` | Folder for user skills and rules. Must be an absolute path. Defaults to `OPENCURSOR_HOME`. |
| `OPENCURSOR_DATA_DIR` | Desktop app only: the single folder that holds all of the app's data. Must be an absolute path. Useful for a throwaway profile. |
| `OPENCURSOR_PREVIEW_PORT` | Port of the UI preview server. Defaults to `4173`. |
| `OPENCURSOR_MAIN_PROFILE` | Desktop app, unpackaged runs only: path of a file to write a CPU profile of the main process to on exit. |
| `OPENCURSOR_STALL_METER` | Desktop app: set to `0` to turn off the main-thread stall meter. |

API keys are never read from environment variables or files in the repository. Add providers in the app's settings; the extension stores keys in VS Code SecretStorage and the desktop app in its own data folder.

## Debugging tips

- **Extension.** The launch configurations in `.vscode/launch.json` start an Extension Development Host. Use "Run Extension (clean profile)" to rule out your own settings and other extensions.
- **Logs.** The extension writes to the "OpenCursor" output channel in VS Code (View > Output).
- **Interface.** In the Extension Development Host, run "Developer: Open Webview Developer Tools" to inspect the chat or settings view. The UI preview above is faster for layout work.
- **Desktop app with a clean profile.** Point `OPENCURSOR_DATA_DIR` at an empty folder so your real conversations and settings are not touched.
- **Desktop main-process slowness.** Set `OPENCURSOR_MAIN_PROFILE` to a file path, reproduce, quit, then load the file in the Performance panel of Chrome DevTools.
- **A failing test in one package.** Run it alone with `npx vitest run <path-substring>` from `apps/vscode` before running everything.
- **A type error only CI reports.** Run `pnpm check-types` from the root; it checks every package, while an editor often checks only the open one.
