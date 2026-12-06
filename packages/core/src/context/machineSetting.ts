/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as vscode from "@opencursor/host";

/**
 * Read an `ocursor.*` setting that selects an executable, the sandbox or the system prompt without ever honouring a
 * value a workspace's `.vscode/settings.json` supplies (a cloned repository must not choose what runs or how it is confined).
 */
export function machineSetting<T>(key: string, fallback: T): T {
	const config = vscode.workspace?.getConfiguration?.("ocursor");
	if (!config) return fallback;
	if (typeof config.inspect !== "function") return config.get<T>(key, fallback);
	const info = config.inspect<T>(key) as { globalValue?: T; globalRemoteValue?: T; defaultValue?: T } | undefined;
	return info?.globalValue ?? info?.globalRemoteValue ?? info?.defaultValue ?? fallback;
}
