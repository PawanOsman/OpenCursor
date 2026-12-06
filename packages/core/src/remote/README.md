<!--
Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>

This file is part of OpenCursor — AI coding agent chat inside VS Code.
https://github.com/PawanOsman/OpenCursor

Licensed under the MIT License. See LICENSE file in the project root.
-->

# Remote / SSH workspaces (desktop only)

A chat can work on a folder on an SSH host. File, search, shell and git tools, the Files / Terminal / Changes panes and the
agent's approvals all operate on the host; Browser and Computer tools stay on this computer.

## Decisions

* **The system OpenSSH client does the work** (`ssh`, resolved from an override, `System32\OpenSSH`, then PATH). `~/.ssh/config`
  (Include, Host patterns, ProxyJump, IdentityFile, agent, known_hosts) is honoured because `ssh` reads it. We parse the config
  only to *list* concrete `Host` aliases (`configHosts.ts`) and use `ssh -G` (read only) for the effective values (`resolve.ts`).
* **A remote workspace is a reference** `ssh://<hostId>/<posix path>` (`ref.ts`). It is stored where a folder path is
  (`FolderMeta.path`, `SessionFolder.path`) and hashed as written by `folderKey`, so remote sessions live under
  `<data>/workspaces/<key>/` like all others. `hostId` is `cfg:<alias>` (config host) or `saved:<uuid>` (app-saved host), so
  renaming or editing a host keeps its sessions.
* **One abstraction, two implementations.** `WorkspaceFs` / `WorkspaceExec` (`types.ts`) have a remote implementation over ssh
  (`fs.ts`, `connection.ts`). A run selects it through an `AsyncLocalStorage` scope (`scope.ts`), exactly like
  `withWorkspaceRoot`. Tool code only swaps its `fs` / `path` import for the scope-aware proxies in `scopedFs.ts`, which forward
  to node unchanged when no remote scope is active (always the case in the VS Code extension and for local chats).
* **Windows has no usable ControlMaster**: every command opens its own ssh connection (non-Windows uses
  `ControlMaster=auto ControlPersist`). A probe with the Win32 OpenSSH client and ControlMaster/ControlPersist made the
  calling process hang (the background master inherits the caller's pipes), so it is deliberately not enabled there. A
  persistent shell worker was NOT built: a desync would corrupt file operations, and the cost measured against the real
  client is roughly 0.2-0.7 s per operation on loopback. Revisit only with a benchmark showing it is needed.
* **Credentials**: key / agent by default. Password, passphrase, keyboard-interactive and host-key questions go through an
  `SSH_ASKPASS` helper (`askpass.ts`, local pipe + one-time token) into the in-window prompt host (`prompts.ts`), never a new
  window. Nothing is written to disk; an optional in-memory cache lasts until disconnect. Background commands run with
  `BatchMode=yes` (or answer only from that cache) so they can never hang on a hidden prompt.
* **Safety parity**: approvals are the same; the "outside the workspace" test uses posix semantics against the remote root;
  Windows shell classifiers are bypassed for the posix remote shell. Every remote path and alias is quoted with `shq` or checked
  against an allow-list; the alias is passed after `--`.
* **Unsupported remotely** (refused with a clear message): SemanticSearch, SearchDocs, ReadLints, language-server tools, worktrees.
  Edits to remote files are applied directly (no local pending-change review record).

## Layout

`runtime.ts` owns hosts, settings, connections and the folder browser calls. `connection.ts` is the per-host state machine
(connecting, connected, reconnecting with backoff, failed), the concurrency queue (default 4) and remote job kill. Desktop glue
lives in `apps/desktop/src/ssh/**` (IPC `desktop:ssh:*`, remote branches of `desktop:fs/git/terminal:*`). UI: Settings page
`settings/panels/SshPanel.tsx`, folder switcher `sidebar/desktop/shell/RemoteSection.tsx` + `RemoteFolderBrowser.tsx`.

## Locate host / Host terminal

`runtime.relink(from, to)` (IPC `desktop:ssh:relink`, chip menu "Locate host...") serves the id of a host that no longer
exists with another host (`<ssh dir>/relink.json`); refs, folder keys and sessions are unchanged. A live host id can never be
re-pointed. "Host terminal (no folder)" (`desktop:terminal:create {hostId}`) opens `ssh -tt` in `$HOME`.

## Tests

`realSsh.test.ts` runs the REAL ssh client against a throwaway ssh2 server (`testSupport/fakeSshd.ts`, 127.0.0.1, generated keys,
temp HOME/config/known_hosts): discovery, host-key trust/mismatch, askpass password/passphrase, Test connection, exec, file ops,
`ssh -tt` typing. ssh2 is a devDependency of packages/core only.

Nothing connects to a real host or key. `testSupport/fake-ssh.cjs` is a drop-in `ssh` that runs the "remote" command in a local
POSIX shell and can simulate refused / dns / timeout / auth / host-key / password / dropped connections and the askpass flow.
`apps/desktop/scripts/ssh-smoke.cjs` drives the built app against it with an isolated data dir.
