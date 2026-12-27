<!--
Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>

This file is part of OpenCursor — AI coding agent chat inside VS Code.
https://github.com/PawanOsman/OpenCursor

Licensed under the MIT License. See LICENSE file in the project root.
-->

# Change Log

All notable changes to the "ocursor" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

### Fixed

- **Settings → Models** now lets you add the same model ID to multiple providers. Removing a manual entry only affects the selected provider.

## [0.2.4] - 2026-12-23

### Added

- **Workflow** tool and **ultracode**: the agent can run a script that coordinates many subagents for large tasks (reviews, migrations, broad searches). A stopped workflow can be resumed, and scripts that do not compile are rejected before anything runs.
- Long conversations are compacted in pieces, and a request that overflows the model's context is recovered by compacting and retrying instead of failing.
- Model picker: it opens on the current model with its options (reasoning effort, context size, thinking) and a **Change model** entry, instead of a long list to scroll through. Catalog options now apply to a model whatever provider type serves it, and custom models get options too, including reasoning effort.
- Model options: **Context budget** accepts a custom token count (for example `262144`) next to the presets, up to the model's documented window when it is known.
- Plain `http` endpoints are accepted on any host for providers, GitLab, remote MCP servers and remote workers, and custom Claude-compatible endpoints can be used without an API key.
- The session details column can be resized.
- Desktop app: headless server mode with a systemd install script, a web access switch, a native context menu, a **PresentFiles** tool with a media viewer, PDFs rendered with pdf.js, and follow-ups shown inline.
- Perplexity requests identify the integration with an `X-Pplx-Integration` header.

### Changed

- Desktop app: server mode, signing and the packaged binary were hardened. Windows builds are signed.

### Fixed

- **Full access** no longer asks for approval for edits to protected paths or files in the app data folder, and a chat's own worktree is not treated as app configuration.
- Approval rules written with Windows backslashes (for example `secrets\**`) now match; before, a deny rule written that way did not apply.
- Codebase indexing: when the editor's extension process stops unexpectedly twice within 15 minutes while the local embedding model is loaded, OpenCursor now turns local indexing off instead of loading the model again after every restart ("Extension host terminated unexpectedly 3 times"). Chat and text search keep working, Settings → Indexing says why, and switching indexing off and on again retries.
- The fixed step cap no longer stops a run when auto continue is on.
- Desktop app: startup freezes, and the open chat losing its messages.
- The title bar adapts to its own column width, the browser pane closes with its last tab, and `AwaitShell` calls are no longer listed as running tasks.
- The no-folder scratch directory is not treated as protected app data.

## [0.2.3] - 2026-12-06

### Added

- Desktop app: **Check for updates**. A small `metadata.json` file at the root of the repository (its `desktop` section) tells the app when a newer release exists, and a banner at the top of the window offers a **Download** button for the installer for your platform (the portable build for portable installs), a link to what's new, and a way to dismiss that version. The check runs at startup and every few hours, only requests that one public file, and can be turned off in **Settings → General**. `pnpm release:metadata` in `apps/desktop` regenerates the file from the release folder.
- Desktop app: **Hardware acceleration** setting (Settings → Appearance), on by default; turning it off applies after a restart. `OPENCURSOR_GPU=0` or `=1` overrides it for one run.
- Settings: a dedicated **Appearance** page with accent color, theme (desktop), text size, animations and hardware acceleration, instead of spreading them across General and Agents.

### Changed

- Desktop app: hardware acceleration is now enabled by default (it was always off before).

## [0.2.2] - 2026-12-06

### Added

- Commit messages: a sparkle button in the Source Control title bar drafts a commit message from the staged changes (or all changes when nothing is staged) using your default model. It only fills the box; nothing is committed.

- Background commands and subagents: long-running shell commands and subagents can detach from the run that started them and keep going. The agent is woken with a note when they finish, and a **Background tasks** card lists what is still running with a stop button for each.
- Conversation messaging: agents can send messages to other conversations and background work can report back to the conversation that started it.
- Markdown rendering: math (KaTeX), Mermaid diagrams, footnotes, and copy buttons on code blocks.
- OpenCursor Desktop (Windows): remote web access with an access token and an optional Cloudflare quick tunnel, portable builds with a data folder beside the executable, and portable keys bound to the Windows user (or to a passphrase, so the folder can move between PCs).
- Desktop: elevated launch on Windows, plus UAC prompt handling including unattended approval for managed machines.
- Desktop: no-folder mode keeps every tool available, and remote (SSH) workspace handling and navigation were extended.
- Mentions can reference skills, plugins and MCP servers; sidebar conversations support drag-and-drop ordering and inline renaming; each session keeps its own composer state.
- Models: provider-scoped model ids, plus Claude Fable and Mythos 5.2, GPT-6.2, Gemini 4 and Qwen4 Max support.
- An inline "This message could not be displayed" fallback with a **Show raw text** toggle, so one message or block that fails to render no longer blanks the whole chat.
- PDF files can be listed as attachments: a PDF is passed to the agent as a file reference that it opens with the Read tool.
- Slash commands in the composer: `/new`, `/mode`, `/stop`, `/init`, `/review`, `/compact [focus]`, custom commands from your commands folders and MCP prompts (`/mcp:server:prompt`).
- Interrupted background subagents are marked after a restart and can be resumed or messaged from their card.
- Mermaid and KaTeX load on demand from separate files, which shrinks the main bundle (the desktop renderer went from 7.5 MB to 1.6 MB).
- Desktop flashes the taskbar and shows a badge when an approval, a question or a finished run is waiting.
- A `conversation` approval type (shown as Other Conversations) governs messaging another conversation; it asks unless every other type is set to allow.
- Line endings and byte-order marks of edited files are preserved.
- Release workflow checks that the tag matches the extension version and runs the unit tests before building.

- Running tasks: a bar above the composer counts what is still running (subagents and background commands). It expands to list them, opens a subagent, shows a command's live output and stops either one.
- Fork from here: any agent message can start a new conversation that keeps everything up to that message.
- Follow-ups: after a run, the composer can offer a follow-up question or a suggested next prompt, and shows a hint badge for accepting it with Tab.
- Conversation list: conversations whose last reply ends in a question or that need your attention are flagged, with more spacing between rows. The host reports the flags, and duplicate rows are merged.
- Composer **+** menu: attach files or images, or insert an `@` mention or a `/` command. It uses the shared popup styling and animation and opens above the button.
- Appearance: a customizable accent color, painted on first load; desktop and its browser view share UI preferences.
- Syntax highlighting for shell commands in tool cards, and a redesigned verification card that shows why checks failed.
- When checks fail after the agent's own edit, the model is sent back to fix them.
- Watchdogs: the agent is taught to wait for a condition with a background watchdog command (with a deadline, a one-line exit reason and cleanup) before resuming.
- Desktop: the app is now named **OpenCursor**, and Linux x64 and arm64 builds (AppImage, deb, tar.gz) are produced alongside the Windows installer and portable builds.
- Computer use: the control indicator and banner match the app theme.
- README: a redesigned README covers the extension and the desktop app, with download links, screenshots and showcase images.

### Security

- Settings changes that start programs, trust project servers, save hooks or send saved API keys to another host are confirmed in a window the Settings page cannot script; a browser signed in remotely cannot change those settings or answer those prompts.
- Deny rules see through wrapper commands, extra whitespace, quote and escape spellings and git global options; PowerShell block comments and `$'` quoting can no longer hide a command from the approval checks.
- NTFS alias spellings and typographic quotes are handled by the approval policy; MCP read-only hints are trusted only for trusted servers.
- Text from background commands, subagents and other conversations is escaped and framed as an automatic notification, not as something you typed.
- Instruction files, rules and skills of a workspace you have not trusted are no longer added to the prompt.
- The hook approval also covers scripts referenced as `"$CLAUDE_PROJECT_DIR"/...` and package or make manifests.
- A packaged desktop build ignores the smoke-test and debugging switches, and resolves programs from trusted locations when it runs elevated.
- Portable key files are bound to the Windows user by default.

### Changed

- Tool cards were redesigned, and task lists are collapsible.
- Settings navigation is grouped, with a phone-sized menu and a shared tab strip.
- Model discovery is more resilient: the last known models are kept when a fetch fails.
- Appearance settings and several UI components were refined.
- Pinned dependency floors were raised to cover advisories reported by `pnpm audit`.
- Remote access starts off every time the desktop app launches; the saved port is kept.
- Links and link buttons are no longer underlined anywhere, and the question card matches the other cards.
- OAuth client identities were updated for Kiro, Claude, Codex and Antigravity.
- Provider switches use toggles and warning and error callouts look the same everywhere in Settings.
- Filled accent buttons use the primary background token.
- The desktop host is detected from an explicit environment flag instead of the app name.
- The workspace is now a monorepo: `apps/vscode`, `apps/desktop`, `packages/core` and `packages/ui`.

### Fixed

- A finished reply stays expanded while its background work is still running, and collapses only once nothing remains or you send a new message.
- Remote access: `@` mentions and `/` commands work in the browser view, including with an input method or after typing quickly.
- Dragging conversation rows no longer flickers the drop slot, and the slot is decided from the layout measured when the drag starts.
- Scroll position stays steady when off-screen turns change height, and the copy button of a code block stays put while it scrolls sideways.
- Switching folders in the desktop app finishes before services reconnect, and a session with the same id in two folders is listed once and opens the folder that holds its transcript.
- A transient read error no longer drops a pending-edit undo record; a subagent starting no longer rotates its parent's run journal; saved context checkpoints survive image pruning; `/compact` followed by an edit cuts at the right message.
- Computer use: the emergency stop is reliable, the Settings status updates live, and audit-log issues were fixed.
- Background command rows are de-duplicated by job id, so two identical commands both appear in the Background tasks card.
- Keyboard access for chat tabs, tab close buttons and the subagent prompt: they can be focused and activated with Enter or Space.

## [0.2.1] - 2026-10-27

### Added

- "Allow editing model output" toggle in the conversation menu: when on, assistant messages and thinking blocks can be edited, and the next request uses the edited history. Provider signatures from the edited step onward are dropped so the request stays valid.
- Models: Claude Sonnet 5.5 and Haiku 5.5, GPT-6.1 Sol and Terra, Gemini 4 Argon, Kimi K3.1 Pro and Grok 4.7, plus newer provider-prefixed aliases (9router `cc/`, `cx/`, `gh/`, `ag/`, `kr/`, etc.) and per-model thinking, effort, context and pricing options.
- Project hook files (`.cursor/hooks.json`, `.claude/settings.json`) now ask for approval of their exact contents, and run only in trusted workspaces.
- Choose where local embeddings run in **Indexing & Docs → Run Embeddings On**: CPU (default) or a specific GPU (DirectML on Windows, CUDA on Linux, Core ML on macOS). GPUs are listed with their real VRAM, identical cards are numbered, and a GPU that fails to load falls back to the CPU with the reason shown.
- Pause and resume codebase indexing while it syncs, without turning indexing off. Progress is saved, file changes queue while paused, search keeps working, and resuming skips files already embedded.
- Steering updates can be edited after the run, without the model-output toggle. Edits update the history the model sees next.

### Changed

- Steering no longer behaves like a new message. The update appears inline in the running response, which keeps its timer and work section, and it reaches the model as guidance for the current task instead of a new request with fresh context. Double Enter (or **Send now**) still interrupts with a new message.
- Large performance pass for low and mid-range machines:
  - Each conversation is stored in its own file and loaded on demand, instead of re-serialising every chat on each save and keystroke.
  - Local embedding runs in a worker thread with a capped thread count, so indexing no longer freezes the editor. Unchanged files and unchanged chunks are not re-embedded, and background indexing pauses while you type or the agent responds.
  - Streaming re-renders only the newest part of a message; earlier messages, the composer and offscreen animations stay idle.
  - The chat view no longer waits for MCP servers at startup; servers connect in parallel, and the first message waits at most a few seconds for their tools.
  - Faster workspace scans and searches with CPU-aware concurrency, shell waits without polling, idle browser shutdown, and cheaper stream parsing and context saves during long runs.
- Claude Sonnet 5.5 uses its `between_tools` thinking mode when thinking is turned off, streams summarised notes between tool calls by default, and generates chat titles without forced tool use.
- Edit buttons sit inside the block they edit (thinking header, steering note, or a gutter beside response text) instead of overlapping content.

### Fixed

- Shell approval rules can no longer be bypassed with braces, redirections, or PowerShell `\;` chaining; unbalanced commands now ask.
- `Rg` is checked for outside-workspace paths; review mode asks for data-carrying web requests, uploads, and MCP tools not marked read-only; web and MCP allow rules match exact origins and names.
- WebFetch blocks private, loopback and metadata addresses, re-checks redirects, and caps response size.
- Tool batches run in the order the model emitted them.
- A webview reload can no longer overwrite a background conversation's transcript; a corrupt pending-edit journal no longer stops activation.
- Choosing a model no longer copies workspace settings into user settings; inline review no longer edits `.vscode/settings.json`.
- Markdown output is sanitised with an allowlist (no inline styles, forms, or event handlers).
- OAuth tokens stay in sync across VS Code windows; sign-in callbacks time out; Antigravity sign-in uses PKCE.
- pnpm dependency overrides now apply; runtime-manifest checks work with CRLF checkouts.
- OpenCode Free requests now use a TLS fingerprint the free tier accepts, matching 9router. The optional `wreq-js` runtime is installed on first use into `~/.opencursor/runtime`; without it, requests fall back to the standard connection.
- The Indexing page no longer shows "Loading…" while the embedding model is idle; it shows the configured device and only reports loading while a model is actually loading.
- Choosing a model or changing settings no longer refetches every provider's model list.

## [0.2.0] - 2026-09-24

### Added

- Rich Markdown editing in the composer, with headings, lists, outlined code blocks, a searchable language picker, automatic language detection, and syntax highlighting in both editable drafts and sent messages.
- Image attachment previews and content-aware RTL/LTR rendering for user and assistant messages.
- Collapsible working sections that retain the final response, elapsed time in hours/minutes/seconds, animated activity indicators, and a subtle transition for changing timer digits.
- Sticky user messages with a fading lower edge, message actions, and a combined changed-files and queued-message tray with Keep All and Undo All controls.
- Provider selection dialogs with icons, separate account/API/custom provider groups, and no-auth connections such as OpenCode Free.
- Multiple API keys and OAuth accounts per provider, grouped credential management, provider-level load balancing, and failover for eligible failures before response content begins.
- Expanded OAuth provider support and model catalogs, including GPT-6 Astra/Sol/Luna, Claude Opus 5.5, Gemini, Grok, DeepSeek, Kimi, GLM, MiniMax, and Qwen families, with provider-specific reasoning, thinking, and context options.
- Provider-prefixed models on custom gateways inherit supported reasoning, thinking, and context controls while preserving the full model ID used for routing.
- Standard and Fast processing choices for supported GPT and Claude models in the model picker, saved per model and provider independently of reasoning settings. Standard remains the default; Fast requires account support, can use extra credits or higher API rates, and depends on custom gateways forwarding the setting.
- Finite documentation discovery and indexing plans with optional AI-assisted page selection, topic priorities, scope and exclusion controls, progress logs, and request/download/time limits. Indexed pages cannot recursively expand the plan.
- Conversation fork/archive, full-history search, persistent queue editing and steering, goals, target-based code review, TODO actions, and isolated conversation worktrees.
- Interactive terminals with stdin, resize, session ownership, and awaited cleanup, plus optional Docker command execution with workspace, network, and resource boundaries.
- Language definition/reference/symbol navigation and rename previews, scoped workspace instructions, and user/workspace skill discovery.
- Persistent collaborator histories and mailboxes, follow-up/resume/list/wait/interrupt tools, and shared goal budget checks.
- Revision-linked verification evidence, durable run journals, restart-safe edit backups, and conflict-aware undo.
- Browser inspection, interaction, screenshots, and console/network evidence using installed Chrome or Edge.
- MCP HTTP/SSE connections, explicit OAuth sign-in, elicitation, resource templates, and typed text/image/binary results.
- Versioned local plugin installation, updates, enable/disable controls, and removal, with namespaced skills and MCP dependencies.
- Authenticated worker jobs pinned to repository revisions, patch export, remote-job controls, and an external-grader evaluation runner.
- Local CPU/RAM/disk/NVIDIA reporting and advisory model-fit guidance.

### Changed

- Unified chat and settings controls, fields, selectors, buttons, switches, icons, borders, and focus states across light, dark, and high-contrast themes. Improved wide-screen settings layouts and narrow chat/subagent layouts.
- Replaced new-chat persona cards with a compact dropdown and selected-persona description. The empty chat adapts to shorter panels without a page scrollbar.
- Added component entrances, panel expansion, tooltips, thinking text, and loading animations with reduced-motion support.
- Provider lists show configured API connections; model settings show enabled, connected providers. Newly added catalog defaults remain available alongside saved choices while explicit disables and valid smaller context budgets are preserved.
- Updated OAuth request formats, model discovery, and provider-specific transport handling. OAuth protocols are maintained as internal TypeScript modules.
- Built-in subagents can be edited and reset to their defaults, but cannot be deleted.
- Expanded thinking panels follow new output while the reader remains at the bottom, pause when scrolled upward, and resume when reopened or returned to the bottom.
- Task lists distinguish pending, running, completed, and paused unfinished work. Unfinished tasks stop animating when the run ends.
- Reduced repeated conversation persistence, indexing work, and webview processing to improve memory use and responsiveness during active and idle sessions.
- Improved lexical/vector retrieval freshness and optional tool-schema loading to reduce context overhead.
- Improved Ollama health/capability reporting, loaded-model memory information, load/unload controls, and cancellable pulls.
- Improved llama.cpp readiness checks, port handling, startup cancellation, shutdown, configuration validation, and resumable GGUF downloads.
- Rewrote the README and recreated interface artwork and feature diagrams, with project credits collected in the README.

### Fixed

- Unrelated settings edits no longer overwrite model options changed in another view. Local Ollama and llama.cpp models retain their provider identity when resolving options, preventing unsupported Fast controls.
- Empty queues send new messages directly without briefly displaying them as queued. Steering keeps a queued message visible with a loading state until it appears in the conversation.
- Manual Stop and deliberate interruption no longer create unwanted continuation requests in the queue.
- Composer keyboard submission now handles Enter, Ctrl/Cmd+Enter, configured send behavior, and IME composition correctly.
- Restored drafts render Markdown immediately. Empty code blocks hide the placeholder, support navigation before and after the block, and can be selected and deleted.
- Code blocks retain syntax highlighting in sent messages, using the selected language or automatic detection.
- Corrected clipped field outlines, model-picker layout shifts, excessive focus outlines, sticky-message gaps, and spacing between changed files and attention notices.
- Verification summaries no longer appear on ordinary responses without relevant work or evidence. Task-list updates handle missing names and preserve useful item text.
- Fixed extension startup/debug launch handling and reduced UI stalls during long conversations and indexing.
- Documentation fetching handles HTML and Markdown sources, deduplicates eligible URLs, and preserves the previous index when fetching or extraction fails.
- Improved Antigravity model availability handling and provider-scoped model routing; models no longer fall through to unrelated providers.
- Corrected public OpenAI Responses routing and supported request options, plus provider-specific reasoning replay for multi-turn tool conversations. Replayed reasoning is included in context budgets.
- Tool calls validate their names and arguments before execution. Repeated trailing `_ide` suffixes resolve only to complete registered built-in tool names and are removed before display. Normalized names remain consistent in streaming activity, timeout handling, and replayed history; unknown-tool errors list available names for recovery.
- Improved provider stream deadlines, Windows process teardown, hook exit-code handling, and reporting of interrupted actions and failed evaluations.

## [0.1.5] - 2026-09-12

### Fixed

- Terminal Commands set to Allow no longer prompts for approval on variables, substitutions, or shell scripts solely because unrelated deny-list rules exist; matching deny rules still block commands

## [0.1.4] - 2026-09-11

### Added

- `Rg` tool runs ripgrep directly with raw arguments on every platform, using the binary bundled with VS Code, so agents no longer shell out to `rg`/`grep`/`findstr`; read-only flags only, capped output, and clear no-match/error exit reporting
- `Wait` tool sleeps for a fixed number of milliseconds (up to two minutes) when a short delay is genuinely needed, and cancels immediately on Stop
- Introduced retrieval evidence tracking to detect repetitive search/read cycles and guide recovery behavior during investigations
- Added session resume continuity for live model history and context state, including persisted todos, so interrupted runs can continue cleanly
- Added integration coverage for interrupted/continued runs, retrieval progress behavior, and the new `Rg`/`Wait` tools

### Changed

- Clarified Task guidance: `run_in_background=false` blocks for a dependent result, `run_in_background=true` runs alongside the parent and the built-in wait delivers results when the turn ends; launch receipts and mode prompts no longer point agents at `AwaitShell` for subagents
- Improved message construction to avoid emitting empty assistant turns in Anthropic flows when only display-only thinking was present
- Updated prompt guidance to emphasize reading file content before editing changes
- Refined run-loop control so repeated unchanged retrieval signals trigger recovery, wrap-up, and pause transitions before continuing
- Persisted live turns, step history, and context state together for reload-safe conversation resumption

### Fixed

- Approval prompts already showing in the chat now resolve immediately when the Behavior policy is changed to Allow or Deny in Settings, instead of waiting for a click on the card
- Prevented premature or repeated investigation loops by detecting unchanged retrieval evidence and nudging the agent toward concrete next action
- Ensured unfinished tool calls are marked and surfaced when runs are interrupted, preserving known results while warning about unconfirmed completions
- Improved session cancellation/cleanup behavior so follow-up messages wait for stop cleanup before resuming

## [0.1.3] - 2026-09-07

### Added

- Provider presets and API key connection cards for Xiaomi MIMO, Atlas Cloud, and Astraflow, plus updated OpenAI, Codex, Claude, and Gemini model catalogs and reasoning/context options
- `ReadContext` tool to search and page through archived conversation content, tool results, edit arguments, and retained terminal output; large MCP tool catalogs load full schemas on demand
- Optional per-tab composer drafts preserve unsent text and attachments when switching chats, including a New Chat tab with an unfinished draft
- Structured question inputs for text, multiline text, numbers, and dates, with required-answer validation and persisted answers
- Live per-model cache usage details distinguish cached, non-cached, and unknown-cache input tokens, and show cache-write tokens when reported
- Automated regression tests and CI checks for provider protocols, agent workflows, runtime installation, packaged extension activation, and leaked secrets

### Changed

- Minimum supported VS Code version lowered from 1.125 to 1.96 for compatibility with IDEs using older extension APIs
- Context compaction saves a separate working checkpoint and todo state while preserving the full chat transcript; archived content remains retrievable and repeated prompt/context payloads are reduced
- Default agent step limit increased from 50 to 200; background subagents deliver results as they finish, and the parent waits for outstanding work before completing
- Provider transports updated for OpenAI Responses and Codex reasoning continuity, Gemini thought signatures, and Anthropic thinking/tool history; transient provider failures retry with backoff
- OAuth sign-in exposes authorization links with Open browser and Copy link actions, clearer errors, and manual recovery when the callback port is unavailable
- Local feature runtimes install on demand from a pinned dependency manifest with integrity verification and recovery from interrupted or concurrent installs
- Large text reads use bounded memory and paginated output; line diffs bound processing work and display clearer truncation notices

### Fixed

- Todo updates tolerate provider field variants, missing fields, and partial updates without wiping existing tasks or freezing the run; continuation handling avoids premature completion and repetitive task loops
- Approval rules remain enforced across mode changes, subagents, compound shell commands, and symlinked external paths; saved user approval preferences survive activation
- File edits and undo operations preserve unsaved editor content and newer changes, serialize concurrent writes, and retain original bytes for restoration; reverting an earlier message only targets edits owned by that chat and turn range
- Pending edit reviews clear when tracked changes become clean after a Git commit
- Queued messages retain their original conversation, model, and mode across tab switches; Stop and chat deletion wait for run cleanup, and restored live questions remain answerable
- Switching chats reliably scrolls to the latest content as long transcripts finish rendering
- Cancelled or replaced OAuth sign-ins cannot save stale accounts; token refresh and account persistence preserve settings and avoid restoring disconnected accounts
- Usage totals retain concurrent parent, subagent, summary, and title requests without double-counting streamed updates; quota refresh/reset controls recover from timeouts, ignore stale replies, and prevent duplicate credit resets
- Provider requests preserve tool and image history, report incomplete streams, and respect explicit provider selections; model discovery retains duplicate model IDs across providers and times out unresponsive catalogs
- Background shell output ordering, cancellation, timeout, and exit-status reporting are more reliable; Grep pagination/counts and web-search result parsing handle incomplete scans and changing result layouts
- Semantic indexes preserve existing data after failed embeddings or incomplete scans and refresh when ignore rules change; semantic and documentation searches reject incompatible embedding configurations. GGUF downloads and model startup handle filename collisions and concurrent loads
- MCP requests and lifecycle hooks honor cancellation and timeouts, surface failures, and apply hook permission decisions; MCP connections refresh after server configuration changes

## [0.1.2] - 2026-08-01

### Changed

- Context pruning removed: tool results and edit args stay verbatim for the full run (thinking still stripped as UI-only)
- Auto-compaction deferred until ~85–92% fill, keeps a larger verbatim tail (~55%), and cools down longer between summaries
- `fitStepsToBudget` drops whole call groups when over budget instead of stubbing dump bodies
- Agent edits never open or focus an editor: diffs open only from an explicit click in the review bar or on an edit card; already-open diffs refresh in place

## [0.1.1] - 2026-07-30

### Added

- Project mode: the agent acts as a project lead and delegates work to a team of subagents, with team selection in the composer and the active team shown in the sidebar
- `TeamDef` teams with built-in presets (Product Manager, and the rest of the default crew) sharing a common protocol for context isolation, role discipline, and code quality
- Built-in subagents and teams can be cloned into editable copies; duplicates get unique names automatically, and custom entities are kept separate from built-ins via a `builtin` flag
- Subagent and team management UI in the settings panel with a table layout for subagents and more responsive modals
- Task and Subagent cards show the subagent type name as a chip for clearer run context
- Durable `ActivityLedger` that records tool actions outside the message history, so past work stays visible without bloating context

### Changed

- Context economy reworked: history is economized around retained recent work, steps are grouped before budget fitting, and system messages carry synthetic markers
- `fitStepsToBudget` now accounts for overhead tokens (system prompt and tool schemas) so requests fit the real budget
- Semantic index throttles rebuilds and delays the startup build during activation; index data structures were reworked for lower memory use, and the search tool avoids unnecessary rebuilds
- Cache invalidation for the index is more precise, with new chunking and embedding constants

## [0.1.0] - 2026-07-27

### Added

- Live terminal output: Shell/AwaitShell stream stdout+stderr into the tool card as it is produced, with auto-scroll and a blinking caret (new `tool-call-progress` event)
- Shell result footer reports the real exit code and outcome (`exit_code=0 success in 1.2s`, failed / aborted / timed out / backgrounded); the card colors itself green or red from it
- Working directory persists across Shell calls in a run — a bare `cd <dir>` moves it, `working_directory` still applies to a single call
- Cards follow the work: thinking, plan, terminal, generic tool, subagent, and grouped explore cards expand while running and collapse when they settle (a manual toggle wins until the state changes)
- Subagent cards show a status badge, the resolved model name and step count as separate chips, a compact list of the two most recent steps, and a live activity line ("Planning next move…")
- Running spinners double as kill switches: hovering any in-flight tool, terminal, or subagent spinner turns it into a stop button that force-terminates that task
- `ListDir` output opens with a one-line legend (`trailing / = directory`) so directories are never mistaken for files
- Centralized `OpenCursor` output channel with structured `logError` reporting, replacing silently swallowed startup/index/tool failures
- Portable `/workspace` path alias accepted from the model on every host OS

### Fixed

- Commands no longer hang after finishing: each command runs in its own child shell and settles on process close, instead of waiting on a persistent REPL that never reported completion
- Killing a command kills its children too (`taskkill /T /F` on Windows, process-group SIGKILL elsewhere), so `pnpm`/`npm` scripts leave no orphans holding the pipe open
- Commands that prompt for input get EOF immediately instead of blocking forever
- Denied shell commands can no longer be smuggled through chaining: `git add -A; git commit …` is checked per command (`;`, `&&`, `||`, `|`, newlines, sub-shells), and the denial names the command that actually tripped the rule
- Todos are per-run context instead of a module global, so concurrent chats no longer clobber each other's task lists
- Outside-workspace detection covers every path-bearing tool input (ListDir, Glob, Grep, SemanticSearch, Shell `working_directory`, …) and resolves paths properly on Windows
- `dir/**` allow rules also match the directory itself, so listing an approved folder no longer re-prompts
- Antigravity and Codex OAuth transports updated (host-correct platform metadata, request ids, model list, Codex `client_version` and prompt cache key); Claude Code sends the CLI beta set
- Gemini tool results are sent with the tool's name instead of its call id

### Changed

- Denied approvals report the blocked subject back to the model so it can pick another approach
- Inline diff review consolidated onto a single diff-view path (virtual original-content provider removed) with more reliable editor refresh
- Antigravity max output tokens raised to 64k
- Subagent tabs render as plain chats — the "Back to chat" header, read-only tag, and Stop button were removed
- Subagent cards expand and collapse with the run itself; the manual chevron toggle is gone
- Quieter chat surface: hover shadows, lift/scale animations, and accent left borders removed from tool cards, message bubbles, approval and error cards, and composer buttons
- Collapsed terminal cards align their prompt, command, and badges on a single vertical center line

## [0.0.9] - 2026-07-25

### Added

- Opus 5 in the model catalog (flagship); curated Claude 5 aliases (Opus / Sonnet / Fable) stay selectable when `/v1/models` lags
- Dynamic default `max_tokens` from model capabilities and reasoning effort
- Adaptive-thinking guards: Opus 5 clamps effort when thinking is disabled; Fable 5 / Mythos reject disable

### Fixed

- Anthropic in-band stream `error` events (overloaded, invalid model, mid-stream rejection) surface instead of empty turns
- Safety-classifier `refusal` finish reason throws a clear error instead of a silent end

### Changed

- 1M context is native default on Opus 5 / Fable 5 / Sonnet 5 / 4.6+; `context-1m` beta header only on older models that still gate it
- Fable 5, Opus 5, and Sonnet 5 offer both 300k and 1M context options (1M default); Sonnet 4.6 offers 200k and 1M

## [0.0.8] - 2026-07-21

### Fixed

- Agents/subagents no longer infinite-loop from mid-task amnesia: live-turn tool results and edit args stay verbatim until the next user message

### Changed

- Context pruning only touches older turns; live turn is fully protected (12 prior results + 6 call batches kept verbatim)
- Auto-compaction soft boundary at 65% / hard at 78%; verbatim tail after summarize raised to 50%

## [0.0.7] - 2026-07-21

### Added

- Lossless persisted chat history for export; pruning, compaction, and thinking removal now affect only the disposable model context
- Context economy layer prunes stale tool dumps during active runs and slims old Write/StrReplace args (keeps four latest results + two latest call batches verbatim)
- Signal-aware stale-output summaries preserve errors, warnings, diffs, and line-addressed evidence
- Compact tool schemas keep every tool callable while removing repeated long descriptions after the initial turn
- Latest-wins dedup: older Read/ListDir/Grep/WebFetch results for the same target become one-line supersede stubs
- Per-run frozen timestamp keeps the cached query block byte-stable across steps (prompt-cache friendly)
- Shell output collapses runs of identical lines into "line ×N" (RTK-style)

### Fixed

- Background subagents no longer false-timeout while still working (removed wall-clock wait; parent awaits real settle or user Stop)
- Parent loop no longer resumes / re-dispatches while a prior Task wave is still running

### Changed

- Auto-compaction starts at safe subtask boundaries after 55% fill; 72% remains the hard safety trigger
- Thinking text no longer counted toward context budget (UI-only; never on the wire)

## [0.0.6] - 2026-07-18

### Added

- Subagents inherit the main agent's context-size limit (auto-compaction applies)
- Expandable, collapsed-by-default task prompt inside the subagent chat view

### Fixed

- Delete tool timing out but not stopping (abort-aware `unlink`/backup read)
- Read supports paths with spaces; directory paths return a clear error
- Chat scrolls to the very bottom when returning to the main agent (tab switch / Back)

### Removed

- Outer timeout budget on subagent Tasks (nested tools already have their own timeouts)

### Changed

- TodoWrite / TodoRead timeout tripled
- Tool outputs trimmed to send fewer tokens to the model (only tools; prompts unchanged)
- Shell result drops pid/running-for/echoed-command header when done; middle-truncated 12k body with collapsed blank lines
- Read caps whole-file reads at 1500 lines with a continue hint (was uncapped)
- ListDir caps at 300 entries (dirs first) with a "more" hint
- SemanticSearch returns 8 hits (was 12), each chunk snippet-capped at 1200 chars
- SearchDocs excerpts snippet-capped at 1200 chars
- Grep abort/timeout output cap 50k → 12k

## [0.0.5] - 2026-07-15

### Added

- Live timeout countdown badges on tools/tasks; kill at zero via host abort
- Shell tool card redesign: full command wrap, meta/body/footer, copy-command button
- Hard budgets for foreground/background subagents so Tasks cannot hang forever
- Stream coalescing for high-frequency agent/UI events (text/thinking/tool args)
- Read tool wall-clock timeouts (`stat` + I/O) and abort-aware path access
- Path normalizer for spaces, quotes, `file://` URIs, and mixed separators

### Fixed

- Tools stuck “Working” after timeout (immediate UI settle + cancel path)
- Read hanging on missing/unreachable/network paths (timeout could not terminate)
- Shell stuck on paths with spaces; PowerShell framing + session queue races
- Invalid path throws in Read/ListDir/Glob and related tools (user-friendly errors)
- Directory paths on Read return a clear error (suggest ListDir/Glob)
- UI freezes from high-frequency stream postMessage / React re-renders
- Read-only tools thrashing CPU/IO when many run in parallel (concurrency cap)

### Changed

- TodoWrite / TodoRead default timeout 5s → 15s
- Read default timeout tightened to match inner I/O budget
- Task tool included in configurable timeouts with countdown UI

## [0.0.4] - 2026-07-15

### Added

- Per-tool hard timeouts so hung Grep/Glob/Shell/etc. cannot block the agent loop forever
- Abort-signal support for long-running tools (walk, grep, shell) so Stop cancels mid-work
- Configurable per-tool timeout seconds in Settings → Agents
- GPU-accelerated local embeddings when available (DirectML / CUDA / CoreML / WebGPU), with CPU fallback
- Indexing page shows GPU/CPU badge plus model and runtime technical details (repo, dtype, ONNX EP, platform)
- Stricter indexable-file filters (source extensions only; skip lockfiles, minified bundles, binaries)

### Changed

- Expanded ignored directories for tools and indexing (`node_modules`, build caches, venvs, vendor, etc.)
- Semantic index walk and file watcher skip non-source trees earlier for faster indexing

## [0.0.3] - 2026-07-15

### Added

- Indexing enable/disable toggle in settings (fully turns off semantic indexing)
- Persistent semantic index across VS Code restarts (warm load from disk)
- Incremental re-index of only changed files on sync/reopen
- Real-time auto-index of new/modified files via workspace file watcher
- Context size dropdown beside the model picker for models without catalog presets
- Default context options (`32k`–`1m`) injected for uncatalogued models

### Changed

- Smart conversation summarization triggers at 80% of the usable context budget
- Subagents run with isolated history (empty parent context); parent only receives the final Task result
- Multitask/background Task waves wait for completion before the parent continues
- Stop/cancel aborts all linked subagents and force-settles open tools, thinking, and compaction UI

### Fixed

- Stuck “working” subagent spinners and unresponsive stop in multitask mode
- Orphaned shell processes when a run is aborted mid-command
- Context ring default aligned with resolved `max_context` (fallback `128k`)

## [0.0.2] - 2026-07-05

### Added

- Per-workspace conversations (existing global conversations migrate automatically)
- GGUF models auto-load on first message with a "loading model" card in chat
- llama.cpp server uses random free ports with retry on bind failure

### Changed

- Composer dropdowns (model picker, mode menu) now position themselves within the viewport and work in edit mode
- All composers share one selected model and mode
- Auto model selection hidden for now; first enabled model is the default

### Fixed

- Production error: `Cannot find package '@huggingface/hub'` (runtime deps now resolved via file URLs)

### Removed

- MCP tool marketplace

## [0.0.1] - 2026-07-05

### Added

- Initial release
- Agent chat sidebar with multi-turn conversations and streaming responses
- Tool suite: file read/write/edit, glob/grep search, shell commands, web search/fetch
- Local model providers: Ollama and llama.cpp, plus OAuth-based cloud providers
- Semantic codebase index for meaning-based search
- MCP (Model Context Protocol) client with external server support
- Approval policy engine with allow/ask/deny rules per tool (shell, edits, web, MCP)
- Inline diff review for AI-proposed edits
- Context mentions, workspace context, and custom rules/hooks
- Settings panel (React webview) for models, features, and approval configuration
- `Ctrl+L` / `Cmd+L` to add editor selection to chat
