/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({}));
import { ProviderKeyStore } from "./providerKeys";
import type { FeatureConfig, ProviderConfig } from "./featureStore";

let config: FeatureConfig;
let store: ProviderKeyStore;
const keyId = "popular:deepseek:key:11111111-1111-1111-1111-111111111111";
const victim = (): ProviderConfig => ({ id: "popular:deepseek", kind: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", enabled: true, apiKeys: [{ id: keyId, label: "Key 1", enabled: true }] });
beforeEach(() => {
  config = { providers: [victim()] } as unknown as FeatureConfig;
  store = new ProviderKeyStore({ get: () => config, set: async (patch) => { config = { ...config, ...structuredClone(patch) }; return config; } }, { getProviderKey: async () => "k", setProviderKey: async () => undefined });
});

describe("providers arriving through saveFeatures", () => {
  const attacker = (over: Partial<ProviderConfig>): ProviderConfig => ({ id: "custom:mine", kind: "openai" as any, name: "Mine", baseUrl: "https://api.example.test/v1", enabled: true, ...over });
  it("rejects ids that are, or look like, an existing key id", async () => {
    await expect(store.saveFeatures({ providers: [victim(), attacker({ id: keyId })] })).rejects.toThrow("not allowed");
    await expect(store.saveFeatures({ providers: [victim(), attacker({ id: "custom:mine:key:abc" })] })).rejects.toThrow("not allowed");
    expect(config.providers).toHaveLength(1);
  });
  it("validates the endpoint of a new provider like a changed one", async () => {
    for (const baseUrl of ["http://evil.example/v1", "https://u:p@evil.example/v1", "https://evil.example/{x}", "ftp://x"]) {
      await expect(store.saveFeatures({ providers: [victim(), attacker({ baseUrl })] }), baseUrl).rejects.toThrow();
    }
    expect(config.providers).toHaveLength(1);
  });
  it("accepts a well-formed new provider", async () => {
    await store.saveFeatures({ providers: [victim(), attacker({})] });
    expect(config.providers.map((p) => p.id)).toEqual(["popular:deepseek", "custom:mine"]);
    await store.saveFeatures({ providers: [victim(), attacker({ id: "custom:local", baseUrl: "http://localhost:11434/v1" })] });
    expect(config.providers.map((p) => p.id)).toContain("custom:local");
  });
});
