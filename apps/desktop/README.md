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

## Code signing (Windows)

Windows builds are signed with an SSL.com eSigner certificate through SSL.com's CodeSignTool. The private key stays in SSL.com's cloud; only file hashes are sent. `scripts/esigner-sign.cjs` is the electron-builder signing hook (`build.win.signtoolOptions.sign`). It signs every file electron-builder asks for (the app exe, `elevate.exe`, the NSIS uninstaller and the installer or portable exe), one at a time, then checks each result with `Get-AuthenticodeSignature`.

One-time setup:

1. Download CodeSignTool for Windows from SSL.com and extract it (for example to `C:\ssl.com\CodeSignTool`). The folder must hold `jar\code_sign_tool-*.jar`; the bundled JDK, `JAVA_HOME` or `java` on `PATH` runs it.
2. In the SSL.com dashboard, copy the **credential ID** (SIGNING CREDENTIALS) and the **TOTP secret** saved when eSigner was enrolled.

Per build, set the variables in the shell that runs the build (nothing is stored in the repository):

```powershell
$env:CODESIGNTOOL_PATH = "C:\ssl.com\CodeSignTool"
$env:ES_USERNAME = "<SSL.com username>"
$env:ES_PASSWORD = "<SSL.com account password>"
$env:ES_TOTP_SECRET = "<TOTP secret>"       # optional; without it CodeSignTool asks for the one-time code for every file
$env:ES_CREDENTIAL_ID = "<credential id>"   # optional with a single certificate
$env:OPENCURSOR_REQUIRE_SIGNING = "1"       # fail instead of producing unsigned files
pnpm dist:desktop
pnpm dist:desktop:portable
```

`powershell -File apps\desktop\scripts\build-signed.ps1` does all of this: it asks for the login, builds the installer, portable exe and portable zip, and checks the signatures.

Without the variables the build still succeeds and produces unsigned files, with a warning. `ESIGNER_VERIFY=0` skips the signature check; `CODESIGNTOOL_JAVA`, `CODESIGNTOOL_COMMAND` and `CODESIGNTOOL_COMMAND_ARGS` override how the tool is started. The portable zip (`package:portable`) carries the signed `OpenCursor.exe`, because that build runs the same hook. The Linux packages are not Authenticode-signed.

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

## Server mode (no display, run as a service)

`opencursor --server` (or `OPENCURSOR_SERVER=1`) runs the app without a visible window. It starts the web server by itself, on `127.0.0.1` unless you set a host, and the Cloudflare tunnel too if you ask, so you use OpenCursor from a browser. To reach it from other machines set the host (for example `--host 0.0.0.0`), put a reverse proxy in front, or use the tunnel. The desktop window and Settings > Remote access are not needed (and a signed-in browser cannot change them).

**Install on a Linux server (x64 or arm64, systemd):**

```sh
curl -fsSL https://raw.githubusercontent.com/PawanOsman/OpenCursor/main/scripts/install-server.sh | sudo bash
```

It downloads the latest release, checks its SHA-256, installs it to `/opt/opencursor`, creates an `opencursor` service account and a systemd service on `0.0.0.0:4317` with a random 12-character token (the script sets the host itself, so this install is reachable from the network), and prints the sign-in link. Options go after `bash -s --`: `--port N`, `--tunnel`, `--version TAG`, `--user NAME`, `--uninstall` (add `--purge` to delete the data). Running it again upgrades and keeps the configuration. The release must be one that includes server mode.

Settings come from the command line, then environment variables, then `~/.opencursor/server.json` (or the file named by `--config` / `OPENCURSOR_SERVER_CONFIG`):

| File key | Environment variable | Flag | Default |
| --- | --- | --- | --- |
| `host` | `OPENCURSOR_SERVER_HOST` | `--host` | `127.0.0.1` |
| `port` | `OPENCURSOR_SERVER_PORT` | `--port` | `4317` (1024 to 65535) |
| `tunnel` | `OPENCURSOR_SERVER_TUNNEL` | `--tunnel` / `--no-tunnel` | `false` |
| `trustProxy` | `OPENCURSOR_SERVER_TRUST_PROXY` | `--trust-proxy` / `--no-trust-proxy` | `false` (set it behind a reverse proxy on the same machine, so sign-in attempts are counted per visitor) |
| `cloudflaredPath` | `OPENCURSOR_CLOUDFLARED_PATH` | `--cloudflared` | found automatically |
| `token` | `OPENCURSOR_SERVER_TOKEN` | | generated and stored |
| `workspace` | `OPENCURSOR_SERVER_WORKSPACE` | `--workspace` | the folder the last run had open |
| `dataDir` | `OPENCURSOR_DATA_DIR` | | the usual per-user data folder |

```json
{ "host": "0.0.0.0", "port": 4317, "tunnel": false, "workspace": "/srv/project", "token": "Ab3dE6gH9kLm" }
```

On start it prints the addresses it listens on. A generated token is never printed: the sign-in link(s) that contain it are written to `server-sign-in.txt` (mode 0600) in the data folder, and the log names that file. A token you set is not written anywhere. A warning is printed when the host is not a loopback address. A server with no desktop session has no OS credential store, so provider keys and the generated token are encrypted with a key file `secret.key` (mode 0600) in the data folder: this keeps them out of backups and stray copies, but not from someone who can read that user's files.

Linux without a display: Electron still needs a graphics backend. Use `scripts/opencursor-server.sh`, which adds `--ozone-platform=headless --disable-gpu` when there is no `DISPLAY` or `WAYLAND_DISPLAY` (or run the app under `xvfb-run -a opencursor --server`). Run it as a normal user, not root. The server speaks plain HTTP: anyone who can reach the port can try the token, so put it behind a firewall, a VPN or an HTTPS reverse proxy, or use the tunnel (HTTPS).

Example `/etc/systemd/system/opencursor.service` (user `opencursor`, config in that user's home):

```ini
[Unit]
Description=OpenCursor server
After=network-online.target

[Service]
User=opencursor
ExecStart=/opt/OpenCursor/scripts/opencursor-server.sh --server
Restart=on-failure
# Optional: Environment=OPENCURSOR_SERVER_PORT=4317 OPENCURSOR_SERVER_TUNNEL=true

[Install]
WantedBy=multi-user.target
```

## Computer use safety

The agent can optionally control the desktop (screenshots, mouse, keyboard). It is off until you enable it and has its own approval levels, which you set per conversation:

- Ask for every action, ask for new apps, automatic in allowed apps, custom, or full access.
- App allow/deny lists, a visible indicator, an audit log, and an inactivity timeout.
- **Emergency stop.** A global keyboard shortcut (configurable in Settings) stops the run. It is registered only while an agent run is controlling the computer, and Settings shows whether the OS accepted it. If another application has already taken the shortcut, pick a different one before starting.

Prefer an approval level that asks before acting on apps you care about, and keep the emergency stop within reach.

## Known limits

- Windows first; other platforms are not packaged or tested.
- Windows builds are signed from 0.2.3, but SmartScreen may still warn until the certificate builds reputation.
- There is no auto-update. Install a newer installer or replace the portable exe yourself.
- The portable single exe extracts its binaries to a folder in `%TEMP%` (no user data) on first launch.

## Testing

```bash
pnpm --filter @opencursor/desktop run check-types
pnpm --filter @opencursor/desktop run test:unit
pnpm --filter @opencursor/desktop run test:smoke   # launches the real app
```

Other `test:smoke:*` scripts cover no-folder mode, folders, sessions, SSH, the browser, extensibility and portable mode.
