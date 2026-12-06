/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/**
 * Chunked upload of a skill package to core. A settings message is capped at 4 MiB, so files travel as
 * 512 KiB base64 chunks, one at a time, each acknowledged by core (`skillChunkAck`).
 */

export const CHUNK_BYTES = 512 * 1024;
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export type DropKind = "zip" | "skill-md" | "unsupported";

export function classifyDroppedFile(file: { name: string; type?: string }): DropKind {
  if (/\.zip$/i.test(file.name) || file.type === "application/zip" || file.type === "application/x-zip-compressed") return "zip";
  if (/^skill\.md$/i.test(file.name)) return "skill-md";
  return "unsupported";
}

export const chunkCount = (size: number) => Math.max(1, Math.ceil(size / CHUNK_BYTES));

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(binary);
}

export function randomId(prefix: string): string {
  const bytes = new Uint8Array(9);
  (globalThis.crypto ?? { getRandomValues: (a: Uint8Array) => { for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); return a; } }).getRandomValues(bytes);
  return `${prefix}-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export interface UploadHooks {
  post: (message: unknown) => void;
  /** Resolves when core acknowledged (or rejected) chunk `index`. */
  waitForAck: (requestId: string) => Promise<{ error?: string }>;
  onProgress?: (done: number, total: number) => void;
  isCancelled?: () => boolean;
}

export async function readChunk(file: Blob, index: number): Promise<string> {
  const slice = file.slice(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES);
  const buffer = typeof slice.arrayBuffer === "function"
    ? await slice.arrayBuffer()
    : await new Promise<ArrayBuffer>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer); reader.onerror = () => reject(reader.error); reader.readAsArrayBuffer(slice); });
  return toBase64(new Uint8Array(buffer));
}

/** Send all chunks of `file`. Throws on a rejected chunk or cancellation. Returns the upload id. */
export async function uploadFile(file: File, hooks: UploadHooks, uploadId = randomId("upload")): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error(`The file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MiB.`);
  const total = chunkCount(file.size);
  for (let index = 0; index < total; index++) {
    if (hooks.isCancelled?.()) { hooks.post({ type: "skillCancelUpload", uploadId }); throw new Error("Cancelled."); }
    const requestId = randomId("chunk");
    const ack = hooks.waitForAck(requestId);
    hooks.post({ type: "skillUploadChunk", requestId, uploadId, index, total, name: file.name, dataBase64: await readChunk(file, index) });
    const result = await ack;
    if (result.error) { hooks.post({ type: "skillCancelUpload", uploadId }); throw new Error(result.error); }
    hooks.onProgress?.(index + 1, total);
  }
  return uploadId;
}

/** Wait for the next window message of `type` carrying `requestId`. */
export function waitForReply<T extends { type: string; requestId?: string }>(type: string, requestId: string, timeoutMs = 120_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { window.removeEventListener("message", listener); reject(new Error("Timed out waiting for OpenCursor.")); }, timeoutMs);
    const listener = (event: MessageEvent) => {
      const data = event.data as T | undefined;
      if (data?.type === type && data.requestId === requestId) { clearTimeout(timer); window.removeEventListener("message", listener); resolve(data); }
    };
    window.addEventListener("message", listener);
  });
}
