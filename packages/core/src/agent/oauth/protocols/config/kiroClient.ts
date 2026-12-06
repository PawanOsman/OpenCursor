/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { createHash } from "node:crypto";
import type { ProtocolCredentials } from "../wireTypes.js";

// Kiro enforces a client-version gate (since 2026-11-09; floor rises to IDE 0.12.291
// on 2027-01-15) and rejects identities such as `kiro-ide/1.0.0` with "This version
// of Kiro is no longer supported". Tracks the current stable IDE release:
// https://prod.download.desktop.kiro.dev/stable/metadata-linux-x64-stable.json
export const KIRO_IDE_VERSION = "1.4.154";
export const KIRO_SDK_VERSION = "1.0.0";
export const KIRO_AGENT_OS = "windows";
export const KIRO_AGENT_OS_VERSION = "10.0.26200";
export const KIRO_NODE_VERSION = "22.21.1";

// The IDE uses a different AWS SDK client per API, and each names itself in the User-Agent.
export const KIRO_SDK_CLIENTS = {
  streaming: { api: "codewhispererstreaming", metrics: "E" },
  runtime: { api: "codewhispererruntime", metrics: "N,E" },
} as const;

export type KiroSdkClient = keyof typeof KIRO_SDK_CLIENTS;

/**
 * User-Agent pair sent on every Kiro / Amazon Q call so no caller falls below the
 * version gate. The machine id hashes the account's most stable identifier, so a
 * rotating access token keeps the same id and no raw credential reaches the header.
 */
export function buildKiroIdentityHeaders(credentials?: ProtocolCredentials | null, client: KiroSdkClient = "runtime"): Record<string, string> {
  const seed =
    credentials?.providerSpecificData?.clientId
    || credentials?.refreshToken
    || credentials?.providerSpecificData?.profileArn
    || credentials?.apiKey
    || credentials?.accessToken
    || "kiro-anonymous";
  const machineId = createHash("sha256").update(String(seed)).digest("hex");
  const { api, metrics } = KIRO_SDK_CLIENTS[client] || KIRO_SDK_CLIENTS.runtime;
  const identity = `KiroIDE-${KIRO_IDE_VERSION}-${machineId}`;
  return {
    "User-Agent":
      `aws-sdk-js/${KIRO_SDK_VERSION} ua/2.1 `
      + `os/${KIRO_AGENT_OS}#${KIRO_AGENT_OS_VERSION} `
      + `lang/js md/nodejs#${KIRO_NODE_VERSION} `
      + `api/${api}#${KIRO_SDK_VERSION} m/${metrics} ${identity}`,
    "x-amz-user-agent": `aws-sdk-js/${KIRO_SDK_VERSION} ${identity}`,
  };
}
