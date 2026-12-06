/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as vscode from "@opencursor/host";
import type { ClassifiedPrompt } from "./askpass";
import type { PromptPort } from "./connection";

/** Prompt port backed by the in-window prompt host (showInputBox / showWarningMessage never open OS windows). */
export function hostPromptPort(): PromptPort {
	return {
		async answer(p: ClassifiedPrompt, hostLabel: string): Promise<string | undefined> {
			if (p.kind === "hostkey") {
				if (!p.fingerprint) {
					// Never offer "Trust" for a key we cannot show: the user would be accepting blind.
					await vscode.window.showWarningMessage(`Cannot verify the host key of ${p.host ?? hostLabel}`, { modal: true, detail: "ssh did not report the server's fingerprint, so it cannot be compared. Connect once from a terminal (ssh " + hostLabel + ") to verify and accept the key, then try again." });
					return "no";
				}
				const detail = [`Host: ${p.host ?? hostLabel}`, p.keyType ? `Key type: ${p.keyType}` : undefined, `Fingerprint: ${p.fingerprint}`,
					"", "Only continue if you trust this server. Compare the fingerprint with the one your server administrator gave you."].filter((l) => l !== undefined).join("\n");
				const choice = await vscode.window.showWarningMessage(`Trust the host key of ${p.host ?? hostLabel}?`, { modal: true, detail }, "Trust and connect");
				return choice === "Trust and connect" ? "yes" : "no";
			}
			const title = p.kind === "passphrase" ? `Key passphrase (${p.keyPath ?? "private key"})`
				: p.kind === "password" ? `Password for ${p.user ? p.user + "@" : ""}${p.host ?? hostLabel}`
				// Text chosen by the server: never titled like a local passphrase/password prompt. The raw text is shown below as the prompt.
				: p.kind === "keyboard" ? `Server prompt from ${hostLabel}`
				: `SSH: ${hostLabel}`;
			return vscode.window.showInputBox({ title, prompt: p.kind === "unknown" || p.kind === "keyboard" ? p.text : undefined, password: p.secret, placeHolder: p.secret ? "Never stored on disk" : undefined, ignoreFocusOut: true } as never);
		},
	};
}
