/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/**
 * Provider and server endpoints may use `https:` or plain `http:` on any host: self-hosted gateways,
 * LAN servers (LM Studio, vLLM, LiteLLM, a company proxy) and containers are often reachable only over
 * HTTP. Other schemes are refused. A saved provider that already holds a key still asks for confirmation
 * before its address changes, so a key cannot be redirected silently.
 */
export function isHttpUrl(url: URL): boolean {
  return url.protocol === "https:" || url.protocol === "http:";
}
