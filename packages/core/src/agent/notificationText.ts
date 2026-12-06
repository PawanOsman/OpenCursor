/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/** Tags the model treats as structure. Text from a background command, a subagent or another conversation must not be able to open or close them. */
const STRUCTURAL_TAGS = /[<＜‹〈]\s*(\/?)\s*[​-‍⁠﻿]*(notification|automatic_notification|user_query|user_update|system_reminder|timestamp|available_skills|rules|attached_file|open_files|user_info)(?![A-Za-z0-9_])/gi;

/** Neutralise structural tags in untrusted notification text so it cannot close its wrapper or pose as the user or the system. */
export function escapeNotificationText(text: string): string {
	return text.replace(STRUCTURAL_TAGS, "&lt;$1$2");
}

/** The model-facing wrapper for an event that was not typed by the user. */
export function wrapNotification(source: string, text: string): string {
	return `<notification source=${JSON.stringify(source.replace(/[<>]/g, " "))}>\n${escapeNotificationText(text)}\n</notification>`;
}
