import { expect, test } from "vitest";
import {
  CLI_STEP_INSTRUCTIONS,
  COMMON_RULES,
  DESIGN_CRAFT,
  DESIGN_INSPIRATION,
  ROLE_INSTRUCTIONS,
  ROLE_NAMES,
  UI_DESIGN_SKILLS,
  WORKSPACE_AGENTS_MD,
} from "../src/index.js";

test("every role name has non-trivial instructions, and nothing extra", () => {
  expect(Object.keys(ROLE_INSTRUCTIONS).sort()).toEqual([...ROLE_NAMES].sort());
  for (const name of ROLE_NAMES) {
    expect(ROLE_INSTRUCTIONS[name].length, name).toBeGreaterThan(200);
    expect(ROLE_INSTRUCTIONS[name].startsWith("# "), `${name} starts with a heading`).toBe(true);
  }
});

test("the shared rules keep the safety guarantees every agent must follow", () => {
  expect(COMMON_RULES).toMatch(/Never edit anything under \.mvpb\//);
  expect(COMMON_RULES).toMatch(/Never push code yourself/);
  expect(COMMON_RULES).toMatch(/never given tokens/i);
  expect(COMMON_RULES).toMatch(/main is protected/);
  expect(COMMON_RULES).toMatch(/never claim "tests pass"/i);
});

test("the workspace guide and step instructions point agents at the CLI", () => {
  expect(WORKSPACE_AGENTS_MD).toContain("mvpb");
  expect(CLI_STEP_INSTRUCTIONS).toContain("mvpb");
});

test("design guides are present and no instruction text embeds a credential", () => {
  for (const g of [DESIGN_CRAFT, DESIGN_INSPIRATION, UI_DESIGN_SKILLS]) expect(g.length).toBeGreaterThan(200);
  const all = [COMMON_RULES, CLI_STEP_INSTRUCTIONS, WORKSPACE_AGENTS_MD, ...Object.values(ROLE_INSTRUCTIONS)].join("\n");
  expect(all).not.toMatch(/gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}/);
});
