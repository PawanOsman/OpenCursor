<!--
Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>

This file is part of OpenCursor, AI coding agent chat inside VS Code.
https://github.com/PawanOsman/OpenCursor

Licensed under the MIT License. See LICENSE file in the project root.
-->

# OpenCursor Desktop

An Electron app (`@opencursor/desktop`) that runs the OpenCursor agent and chat UI outside VS Code. It shares `@opencursor/core` and `@opencursor/ui` with the extension. Windows is the supported platform.

## Run

From the repository root:

```bash
pnpm install --frozen-lockfile
pnpm desktop            # build and launch
pnpm desktop:admin      # build and launch elevated
pnpm desktop:portable   # build and launch with data beside the app
```

## Build and package (Windows)

| Command (from the repo root) | Result |
| --- | --- |
| `pnpm build:desktop` | Bundle only (`dist/`). |
| `pnpm package:desktop` | Unpacked app folder (`electron-builder --win --dir`) in `apps/desktop/release`. |
| `pnpm dist:desktop` | NSIS installer in `apps/desktop/release`; per-user, lets you choose the install folder. |
| `pnpm package:desktop:portable` | Unpacked portable folder in `apps/desktop/release/portable`, with a `portable.flag` marker. |
| `pnpm dist:desktop:portable` | Single portable `.exe` (`OpenCursor-<version>-portable.exe`) in `apps/desktop/release/portable`. |

The same scripts exist in `apps/desktop/package.json` as `package:win`, `dist:win`, `package:portable` and `dist:portable`. The app does not require administrator rights.

## Data folder

Everything the app stores (settings, providers, conversations, sessions, indexes, browser profile) lives under one data root:

| Mode | Location |
| --- | --- |
| Default | The Electron user-data directory (app data). |
| Portable | `data` next to the executable. Used by the portable exe, a build with `portable.flag` beside it, the `--portable` flag, or `OPENCURSOR_PORTABLE=1`. |
| Custom | The absolute path in `OPENCURSOR_DATA_DIR`. |

Portable builds bind keys to the current Windows user and PC by default. Set a passphrase to keep them usable when the folder moves between PCs (the app asks you to unlock them). `pnpm --filter @opencursor/desktop run import:appdata` imports data from the default location.

## Remote access

Settings has a **Remote access** page. When enabled, the app serves its web view on `127.0.0.1` only (default port 4317, any port from 1024 to 65535) and you sign in with an access token. To reach it from another device, turn on the optional Cloudflare quick tunnel, which needs the `cloudflared` executable (found automatically or set by path). Treat the token like a password: anyone holding it controls the agent in your workspace.

## Computer use safety

The agent can optionally control the desktop (screenshots, mouse, keyboard). It is off until you enable it and has its own approval levels, which you set per conversation:

- Ask for every action, ask for new apps, automatic in allowed apps, custom, or full access.
- App allow/deny lists, a visible indicator, an audit log, and an inactivity timeout.
- **Emergency stop.** A global keyboard shortcut (configurable in Settings) stops the run. It is registered only while an agent run is controlling the computer, and Settings shows whether the OS accepted it. If another application has already taken the shortcut, pick a different one before starting.

Prefer an approval level that asks before acting on apps you care about, and keep the emergency stop within reach.

## Known limits

- Windows first; other platforms are not packaged or tested.
- Builds are unsigned, so Windows SmartScreen may warn on first run.
- There is no auto-update. Install a newer installer or replace the portable exe yourself.
- The portable single exe extracts its binaries to a folder in `%TEMP%` (no user data) on first launch.

## Testing

```bash
pnpm --filter @opencursor/desktop run check-types
pnpm --filter @opencursor/desktop run test:unit
pnpm --filter @opencursor/desktop run test:smoke   # launches the real app
```

Other `test:smoke:*` scripts cover no-folder mode, folders, sessions, SSH, the browser, extensibility and portable mode.
