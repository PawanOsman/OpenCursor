/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { ContentBlock } from "@modelcontextprotocol/sdk/types.js";

export const MAX_MCP_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_MCP_RESOURCE_BYTES = 16 * 1024 * 1024;
/** Most text an MCP prompt may expand to. */
export const MAX_MCP_PROMPT_BYTES = 64 * 1024;

export function decodeMcpBlob(data: string, maximum = MAX_MCP_RESOURCE_BYTES): Buffer {
  if (data.length > Math.ceil(maximum / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error("MCP binary content is malformed or exceeds the supported size.");
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > maximum || bytes.toString("base64").replace(/=+$/, "") !== data.replace(/=+$/, "")) throw new Error("MCP binary content is malformed or exceeds the supported size.");
  return bytes;
}

/** The current provider message contract supports one bounded image per tool result. */
export function firstMcpImage(contents: ContentBlock[]): { mime: string; base64: string } | undefined {
  for (const content of contents) {
    const image = content.type === "image" ? { mime: content.mimeType, base64: content.data }
      : content.type === "resource" && "blob" in content.resource ? { mime: content.resource.mimeType ?? "", base64: content.resource.blob } : undefined;
    if (!image || !/^image\/(png|jpeg|webp|gif)$/i.test(image.mime)) continue;
    try {
      const bytes = decodeMcpBlob(image.base64, MAX_MCP_IMAGE_BYTES);
      const mime = image.mime.toLowerCase();
      const valid = mime === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : mime === "image/jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
          : mime === "image/gif" ? /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("ascii"))
            : bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
      if (valid) return image;
    } catch { /* Keep the textual omission marker. */ }
  }
  return undefined;
}

interface PromptMessage { role: string; content: ContentBlock }

function promptBlockText(content: ContentBlock): string {
	switch (content.type) {
		case "text": return content.text;
		case "image": case "audio": return `[${content.type} ${content.mimeType}; ${Math.floor(content.data.length * 3 / 4)} bytes omitted]`;
		case "resource": return "text" in content.resource ? content.resource.text : `[binary resource ${content.resource.uri}; ${content.resource.mimeType ?? "unknown MIME type"}]`;
		case "resource_link": return `[resource ${content.name}: ${content.uri}]`;
		default: return "";
	}
}

/** The longest prefix of `text` within `maxBytes` of UTF-8, never ending inside a character. */
function clipUtf8(text: string, maxBytes: number): string {
	const bytes = Buffer.from(text, "utf8");
	if (bytes.length <= maxBytes) return text;
	return bytes.subarray(0, maxBytes).toString("utf8").replace(/�+$/, "");
}

/**
 * The messages of a prompts/get result as one user prompt. Roles are only labelled when the prompt mixes them
 * (a typical prompt is a single user message). Binary parts become short placeholders; the result is capped.
 */
export function formatMcpPromptMessages(messages: readonly PromptMessage[], maxBytes = MAX_MCP_PROMPT_BYTES): { text: string; truncated: boolean } {
	const label = messages.some((message) => message.role !== "user");
	const joined = messages
		.map((message) => ({ role: message.role, text: promptBlockText(message.content) }))
		.filter((message) => message.text)
		.map((message) => label ? `${message.role === "user" ? "User" : "Assistant"}: ${message.text}` : message.text)
		.join("\n\n");
	const clipped = clipUtf8(joined, maxBytes);
	return clipped === joined ? { text: joined, truncated: false } : { text: `${clipped}\n[prompt truncated at ${Math.floor(maxBytes / 1024)} KB]`, truncated: true };
}
