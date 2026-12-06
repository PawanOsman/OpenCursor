/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
const lock = vi.hoisted(() => ({ failures: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const rename = async (from: string, to: string) => { if (lock.failures-- > 0) throw Object.assign(new Error("EPERM"), { code: "EPERM" }); return actual.rename(from, to); };
  return { ...actual, rename, default: { ...actual, rename } };
});
import { durableWrite, atomicWrite, withTransientFsRetry } from "./durableFiles";

const dirs: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true }); });
const tmp = async () => { const d = await fs.mkdtemp(path.join(os.tmpdir(), "ocursor-durable-")); dirs.push(d); return d; };
const busy = (code: string) => Object.assign(new Error(code), { code });

it("retries transient Windows errors, then succeeds", async () => {
  let calls = 0;
  const value = await withTransientFsRetry(async () => { if (++calls < 3) throw busy("EBUSY"); return "ok"; }, 5, 1);
  expect(value).toBe("ok"); expect(calls).toBe(3);
});

it("does not retry other errors and gives up after the bounded attempts", async () => {
  let calls = 0;
  await expect(withTransientFsRetry(async () => { calls++; throw busy("ENOENT"); }, 5, 1)).rejects.toMatchObject({ code: "ENOENT" });
  expect(calls).toBe(1);
  calls = 0;
  await expect(withTransientFsRetry(async () => { calls++; throw busy("EPERM"); }, 3, 1)).rejects.toMatchObject({ code: "EPERM" });
  expect(calls).toBe(3);
});

it.each([["durableWrite", durableWrite], ["atomicWrite", atomicWrite]] as const)("%s survives a briefly locked target", async (_name, write) => {
  const file = path.join(await tmp(), "target.json");
  lock.failures = 2;
  await write(file, "data");
  expect(await fs.readFile(file, "utf8")).toBe("data");
});
