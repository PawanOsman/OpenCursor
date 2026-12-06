/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { classifyPrompt } from "./askpass";
import { classifySshFailure } from "./classify";

describe("classifyPrompt with Windows key paths", () => {
	it("recognises a passphrase prompt whose path contains a drive colon", () => {
		const p = classifyPrompt("Enter passphrase for key 'C:/Users/me/AppData/Local/Temp/id_test':");
		expect(p.kind).toBe("passphrase");
		expect(p.keyPath).toBe("C:/Users/me/AppData/Local/Temp/id_test");
		expect(p.secret).toBe(true);
		expect(classifyPrompt("Enter passphrase for /home/me/.ssh/id_ed25519: ").keyPath).toBe("/home/me/.ssh/id_ed25519");
	});
});

describe("classifySshFailure host key vs later failures", () => {
	const prompt = "The authenticity of host 'h' can't be established.\nED25519 key fingerprint is SHA256:abc.\nAre you sure you want to continue connecting (yes/no)?";
	it("an unaccepted host key is hostkey-unknown", () => {
		expect(classifySshFailure(prompt + "\nHost key verification failed.").kind).toBe("hostkey-unknown");
		expect(classifySshFailure(prompt).kind).toBe("hostkey-unknown");
	});
	it("a verbose log whose key was accepted classifies the real failure (auth)", () => {
		const log = prompt + "\nWarning: Permanently added 'h' (ED25519) to the list of known hosts.\ndebug1: Authentications that can continue: password\nu@h: Permission denied (password).";
		expect(classifySshFailure(log).kind).toBe("auth");
	});
});
