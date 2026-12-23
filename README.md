<!--
Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>

This file is part of OpenCursor, AI coding agent chat inside VS Code.
https://github.com/PawanOsman/OpenCursor

Licensed under the MIT License. See LICENSE file in the project root.
-->

<p align="center">
  <img src="docs/images/banner.png" alt="OpenCursor: an open-source AI coding agent in VS Code and on your desktop." width="100%" />
</p>

<p align="center">
  <a href="#download">Download</a> ·
  <a href="#the-vs-code-extension">VS Code extension</a> ·
  <a href="#the-desktop-app">Desktop app</a> ·
  <a href="#models">Models</a> ·
  <a href="#build-from-source">Build from source</a> ·
  <a href="https://github.com/PawanOsman/OpenCursor/releases">Releases</a>
</p>

<h3 align="center">Download</h3>

<p align="center">
  <a href="https://github.com/PawanOsman/OpenCursor/releases/latest"><img alt="Desktop app" src="https://img.shields.io/badge/Desktop%20app-Windows%20%C2%B7%20Linux-8b7cf8?style=for-the-badge&logo=github&logoColor=white" /></a>
  <a href="https://github.com/PawanOsman/OpenCursor/releases/latest"><img alt="VS Code extension" src="https://img.shields.io/badge/VS%20Code%20extension-.vsix-007acc?style=for-the-badge&logo=visualstudiocode&logoColor=white" /></a>
</p>

<p align="center">
  <b><a href="https://github.com/PawanOsman/OpenCursor/releases/latest">Download the latest release from GitHub Releases</a></b><br />
  Desktop 0.2.3: <a href="https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-Setup.exe"><code>Setup.exe</code></a> / <a href="https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-portable.exe"><code>portable.exe</code></a> (Windows),
  <a href="https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-linux-x86_64.AppImage"><code>.AppImage</code></a> / <a href="https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-linux-amd64.deb"><code>.deb</code></a> (Linux x64) ·
  Extension: <a href="https://github.com/PawanOsman/OpenCursor/releases/download/0.2.4/ocursor-0.2.4.vsix"><code>ocursor-0.2.4.vsix</code></a> or the <a href="https://marketplace.visualstudio.com/items?itemName=pkrd.ocursor">Marketplace</a>
</p>

**OpenCursor is an open-source AI coding agent.** You bring the model (an account, your own API keys, or a local model with Ollama or llama.cpp). It works in your workspace with tools to read and edit files, search code and run commands, and you review, keep or undo everything it changed.

It ships in two forms that share the same agent core and the same chat interface:

| | VS Code extension | Desktop app |
| --- | --- | --- |
| What it is | A sidebar chat inside VS Code (`ocursor`, publisher `pkrd`) | A standalone Electron app (OpenCursor Desktop) |
| Platforms | Anywhere VS Code 1.96+ runs | Windows x64, Linux x64 and arm64 |
| Best for | Working next to your editor, with VS Code language features | A dedicated agent window with tasks, a browser pane, remote access and computer use |
| Settings and models | Shared | Shared |

## Download

Grab the build you need from the [latest release on GitHub](https://github.com/PawanOsman/OpenCursor/releases/latest). Every release also lists a `SHA256SUMS.txt` so you can verify what you downloaded.

### VS Code extension

| Option | How |
| --- | --- |
| VS Code Marketplace | [Install OpenCursor Agent](https://marketplace.visualstudio.com/items?itemName=pkrd.ocursor) |
| Offline `.vsix` | Download [`ocursor-0.2.4.vsix`](https://github.com/PawanOsman/OpenCursor/releases/download/0.2.4/ocursor-0.2.4.vsix) (or pick another version from the [releases page](https://github.com/PawanOsman/OpenCursor/releases)), then run **Extensions: Install from VSIX...** in VS Code |

### Desktop app

The current version is **0.2.3**. Every link below downloads that version's file directly; older versions are on the [releases page](https://github.com/PawanOsman/OpenCursor/releases).

| Platform | Download | Notes |
| --- | --- | --- |
| Windows x64 | [`OpenCursor-0.2.3-Setup.exe`](https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-Setup.exe) | Per-user installer. Lets you choose the install folder and needs no administrator rights. |
| Windows x64 (portable) | [`OpenCursor-0.2.3-portable.exe`](https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-portable.exe) or [`OpenCursor-0.2.3-win-x64-portable.zip`](https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-win-x64-portable.zip) | Keeps all data in a `data` folder next to the app. Good for a USB drive. |
| Linux x64 | [`OpenCursor-0.2.3-linux-x86_64.AppImage`](https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-linux-x86_64.AppImage), [`OpenCursor-0.2.3-linux-amd64.deb`](https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-linux-amd64.deb) or [`OpenCursor-0.2.3-linux-x64.tar.gz`](https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-linux-x64.tar.gz) | Make the AppImage executable and run it, or install the `.deb`. |
| Linux arm64 | [`OpenCursor-0.2.3-linux-arm64.AppImage`](https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-linux-arm64.AppImage), [`OpenCursor-0.2.3-linux-arm64.deb`](https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-linux-arm64.deb) or [`OpenCursor-0.2.3-linux-arm64.tar.gz`](https://github.com/PawanOsman/OpenCursor/releases/download/0.2.3/OpenCursor-0.2.3-linux-arm64.tar.gz) | Same as x64. |

All files are on the [releases page](https://github.com/PawanOsman/OpenCursor/releases). There are no 32-bit builds. Windows desktop builds are code-signed, though SmartScreen may still warn on first run until the certificate builds reputation, and there is no auto-update: install a newer build or replace the portable exe yourself.

## Quick start

1. **Install** the extension or the desktop app (see [Download](#download)).
2. **Connect a model.** Open Settings, then **Providers**. Add an account or API key, or set up **Ollama** or **llama.cpp** for local inference.
3. **Pick a model and describe your task.** Enable models under **Models**, choose one in the composer and start a conversation. In VS Code, `Ctrl+L` (`Cmd+L` on macOS) adds your editor selection.
4. **Review the result.** Inspect tool activity and file changes, then **Keep All** or **Undo All**. Permission controls decide which actions need your approval.

## The VS Code extension

<img src="docs/images/showcase-extension.png" alt="The OpenCursor sidebar in VS Code: a conversation with highlighted code and a Keep or Undo bar, a goal with queued follow-ups, and the slash command menu." width="100%" />

- **Workspace-aware chat.** Mention files, folders, selections, docs, terminal output and Git context with `@`. Run commands with `/`. Keep conversations in tabs with saved drafts and searchable history.
- **Rich messages.** Write Markdown in the composer, paste images, and read highlighted code, math, Mermaid diagrams and footnotes. Both LTR and RTL text work.
- **Visible progress.** Follow collapsible work activity, tool calls, task lists and subagents. A bar above the composer shows what is still running in the background, and lets you open a subagent or watch a command's live output.
- **Steer while it works.** Queue follow-ups, reorder or edit them, steer an active run, or send something new to interrupt it. Fork any conversation from any agent message.
- **Real tools.** Read and edit files, search code, run terminal commands, inspect language symbols through VS Code, and verify behaviour in a browser.
- **Change review.** Inspect each changed file and hunk in the editor, then keep or undo.
- **Modes.** **Agent** carries out changes under your permissions, **Ask** is read-only, **Plan** saves a plan without editing code, **Project** and **Multitask** coordinate larger work.

The extension [README](apps/vscode/README.md) is the full user guide.

## The desktop app

<img src="docs/images/showcase-desktop.png" alt="OpenCursor Desktop: a task list on the left, the conversation in the middle, and environment, context, background tasks and changes panels on the right." width="100%" />

OpenCursor Desktop runs the same agent outside VS Code, in its own window with a layout built for long agent runs.

- **A window for agent work.** A conversation list, an environment and context panel, background tasks, and a changes panel with per-file review. A built-in terminal and browser pane sit beside the chat.
- **Folders and sessions.** Switch between workspaces and keep separate sessions, including remote machines over SSH.
- **Remote access.** Turn it on in Settings to serve the full UI over HTTP and WebSocket on `127.0.0.1` (default port 4317). You sign in with an access token. It is **off every time the app starts**. To reach it from another device, enable the optional Cloudflare quick tunnel (needs `cloudflared`).
- **Computer use.** Optionally let the agent see and control the desktop (screenshots, mouse, keyboard). It is off until you enable it, has approval levels per conversation, app allow and deny lists, an audit log and a global **emergency stop** shortcut.
- **Portable mode.** Run with all data beside the app, or point `OPENCURSOR_DATA_DIR` at any folder. Portable data is bound to the current Windows user and PC unless you set a passphrase.

See the desktop [README](apps/desktop/README.md) for data folders, packaging and limits.

## Models

<img src="docs/images/showcase-settings.png" alt="OpenCursor settings with pages for providers, models, agents, rules and skills, subagents, tools and MCP, hooks, and indexing." width="100%" />

| Connection | Examples |
| --- | --- |
| **Accounts** | Claude Code, OpenAI Codex, Google Antigravity, Gemini CLI, GitHub Copilot, Kiro, Kimi Code and more, through browser, device-code or token-import sign-in |
| **API providers** | OpenAI, Anthropic, Google Gemini, OpenRouter, xAI, DeepSeek, Moonshot/Kimi, Z.ai, MiniMax, Qwen, Groq, Mistral, Together, Fireworks |
| **Custom endpoints** | Any OpenAI-compatible or Anthropic-compatible base URL |
| **Local models** | Ollama, and llama.cpp with GGUF search, download and runtime management |
| **No-auth** | OpenCode Free |

Add several credentials for one provider and OpenCursor balances across them (first-available or round-robin, with quota-aware choices for supported accounts) and fails over on eligible errors. Supported GPT and Claude models offer a **Fast** processing option in the model picker.

## Context, search and extensibility

- **Semantic code search** with local embeddings plus text matching, updated incrementally and aware of unsaved editor content.
- **Documentation indexing** (`@Docs`) from a page or section, with a bounded crawl and an index that keeps the last good version if an update fails.
- **Instructions, rules, skills and personas** at user and workspace level.
- **MCP servers and hooks** to add tools and run scripts around lifecycle events.
- **Subagents, goals and watchdogs.** Delegate work, track an objective with an optional token budget, and let the agent wait on a background watchdog command before continuing.
- **Git worktrees, Docker execution, plugins and remote worker jobs** for isolated or off-machine runs.

## How it fits together

<img src="docs/images/architecture.png" alt="Two shells, the VS Code extension and the desktop app, share the @opencursor/ui React interface, which sits on @opencursor/core: the agent loop, tools, providers and stores." width="100%" />

This repository is a pnpm monorepo:

| Part | Path | What it is |
| --- | --- | --- |
| **VS Code extension** | [`apps/vscode`](apps/vscode) | The extension. Requires VS Code 1.96 or newer. |
| **Desktop app** | [`apps/desktop`](apps/desktop) | The Electron app. |
| **Core** | [`packages/core`](packages/core) | `@opencursor/core`: agent loop, tools, providers, stores and host-independent logic. |
| **UI** | [`packages/ui`](packages/ui) | `@opencursor/ui`: the React chat and settings UI shared by both apps. |

```text
apps/
  vscode/     VS Code extension: entry points, esbuild config, README, CHANGELOG, runtime scripts
  desktop/    Electron app: main process, preload, renderer, packaging scripts
packages/
  core/       agent loop, tools, providers, stores, integrations, shared types
  ui/         sidebar chat and settings (React), shared components and styles
docs/images/  README screenshots and diagrams
.github/      CI and release workflows
```

## Build from source

You need Node.js 22 and pnpm (the version is pinned by `packageManager` in `package.json`).

```bash
git clone https://github.com/PawanOsman/OpenCursor.git
cd OpenCursor
pnpm install --frozen-lockfile
```

| Goal | Command |
| --- | --- |
| Build the extension | `pnpm build` |
| Rebuild on change | `pnpm watch` |
| Run the extension in VS Code | open the repo in VS Code and press `F5` |
| Package the extension | `pnpm package`, or `pnpm vsix` for an installable `.vsix` in `apps/vscode` |
| Run the desktop app | `pnpm desktop` (`pnpm desktop:admin` elevated, `pnpm desktop:portable` portable) |
| Build the desktop bundle | `pnpm build:desktop` |
| Windows unpacked build / installer | `pnpm package:desktop` / `pnpm dist:desktop` |
| Windows portable build | `pnpm package:desktop:portable` / `pnpm dist:desktop:portable` |

### Tests

```bash
pnpm check-types   # TypeScript for every package
pnpm lint          # ESLint
pnpm test:unit     # Vitest suites of every package
```

Run a subset from `apps/vscode`, which also covers `packages/core` and `packages/ui`:

```bash
cd apps/vscode
npx vitest run <path-substring>
```

The extension also has `test:browser`, `test:runtime`, `test:host` and `test:worker`, and the desktop app has `test:smoke*` scripts. CI runs these; see [CONTRIBUTING.md](CONTRIBUTING.md).

### Regenerating the README images

The screenshots come from the production UI with sample data. From `apps/vscode`, run `pnpm run compile`, start `pnpm run preview:ui`, then:

```bash
node scripts/render-readme-screens.cjs     # sidebar and settings captures into docs/images
node scripts/render-readme-desktop.cjs     # desktop capture (needs the desktop renderer served by a mock web host)
node scripts/render-readme-showcase.cjs    # banner, showcases and architecture diagram
```

## Security model

- **Approval modes.** Each conversation chooses how much the agent may do without asking: *Ask for approval*, *Approve for me* (auto-review, asks only for actions that look unsafe), *Full access*, or *Custom* with per-action permissions and saved rules. Covered actions are shell commands, edits, deletes, MCP tools, web access and paths outside the workspace.
- **Workspace trust.** In VS Code, project hook files (`.cursor/hooks.json`, `.claude/settings.json`) are shown for approval by their exact contents and run only in trusted workspaces. Project MCP servers must be trusted before they are enabled.
- **Secrets.** The extension keeps API keys and account tokens in VS Code SecretStorage. The desktop app keeps them in its own data folder; portable builds bind them to your Windows user and PC unless you set a passphrase.
- **Remote access** is off at every start, listens on `127.0.0.1` only and requires an access token.
- **Computer use** has its own approval levels, app restrictions and an emergency-stop shortcut.
- **Your data.** Conversations, drafts, indexes and edit-recovery data stay on your machine. Inference goes to the endpoint you configure, and hosted models receive the context a request needs.

## Contributing

Bug reports, documentation fixes, provider fixes and pull requests are welcome. [Open an issue](https://github.com/PawanOsman/OpenCursor/issues) with steps to reproduce, your VS Code or desktop version and the provider involved, and remove credentials from anything you paste. For code changes include focused verification, and screenshots when the interface changes. See [CONTRIBUTING.md](CONTRIBUTING.md).

- [CONTRIBUTING.md](CONTRIBUTING.md): setup, branch and commit conventions, and the pull request process.
- [DEVELOPER.md](DEVELOPER.md): code structure, build and test commands, environment variables and debugging tips.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md): the standards everyone taking part is expected to follow.
- [CHANGELOG.md](apps/vscode/CHANGELOG.md): what changed in each release.

## License

MIT. See [LICENSE](LICENSE).

## Credits

- **[Codex](https://github.com/openai/codex)** by OpenAI inspired the interface design, styling and interaction patterns.
- **[9router](https://github.com/decolua/9router)** provided the foundation for the provider integrations and account sign-in support.
