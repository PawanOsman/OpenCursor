/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { allPersonas, BUILTIN_PERSONAS, getPersona, sanitizeHiddenPersonaIds, visiblePersonas, type Persona } from "./personas";

const custom: Persona[] = [{ id: "mine", name: "Mine", description: "d", prompt: "p" }];

describe("built-in personas", () => {
  it("ships AI Researcher and Developer with real prompts, icons and unique ids", () => {
    const ids = BUILTIN_PERSONAS.map((persona) => persona.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.slice(0, 4)).toEqual(["default", "software-engineer", "ai-researcher", "developer"]);
    const researcher = getPersona(BUILTIN_PERSONAS, "ai-researcher");
    const developer = getPersona(BUILTIN_PERSONAS, "developer");
    expect(researcher).toMatchObject({ name: "AI Researcher", builtin: true, icon: "search" });
    expect(developer).toMatchObject({ name: "Developer", builtin: true, icon: "terminal" });
    expect(researcher.prompt).toMatch(/Never invent a citation/);
    expect(developer.prompt).toMatch(/Read before you write/);
    for (const persona of BUILTIN_PERSONAS) { expect(persona.prompt.length).toBeGreaterThan(40); expect(persona.description).toBeTruthy(); }
  });
});

describe("computer operator persona", () => {
  it("instructs computer use and returning to OpenCursor with a short result", () => {
    const op = getPersona(BUILTIN_PERSONAS, "computer-operator");
    expect(op).toMatchObject({ name: "Computer Operator", builtin: true, icon: "laptop" });
    expect(op.prompt).toMatch(/focus_window/);
    expect(op.prompt).toMatch(/first action is list_displays/);
    expect(op.prompt).toMatch(/OpenCursor/);
    expect(op.prompt).toMatch(/short result/);
  });
});

describe("visiblePersonas", () => {
  it("returns everything when nothing is hidden and leaves allPersonas unchanged", () => {
    expect(visiblePersonas(custom).map((p) => p.id)).toEqual(allPersonas(custom).map((p) => p.id));
    expect(allPersonas(custom)).toHaveLength(BUILTIN_PERSONAS.length + 1);
  });
  it("hides built-in and custom personas but never default", () => {
    const ids = visiblePersonas(custom, ["developer", "mine", "default"]).map((p) => p.id);
    expect(ids).not.toContain("developer");
    expect(ids).not.toContain("mine");
    expect(ids).toContain("default");
  });
  it("keeps a hidden persona that an existing chat uses", () => {
    expect(visiblePersonas(custom, ["developer"], ["developer", undefined]).map((p) => p.id)).toContain("developer");
  });
});

describe("sanitizeHiddenPersonaIds", () => {
  it("keeps only known, non-default, non-active ids without duplicates", () => {
    expect(sanitizeHiddenPersonaIds(["developer", "developer", "ghost", "default", "ai-researcher", 4], custom, "ai-researcher")).toEqual(["developer"]);
    expect(sanitizeHiddenPersonaIds("nope", custom, "default")).toEqual([]);
    expect(sanitizeHiddenPersonaIds(["mine"], custom, "default")).toEqual(["mine"]);
    expect(sanitizeHiddenPersonaIds(["mine"], [], "default")).toEqual([]);
  });
});
