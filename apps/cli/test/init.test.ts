import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { loadState } from "@mvpb/core";
import { buildProgram } from "../src/program.js";
import { put, validSpec } from "./fixtures.js";

let root: string;
let lines: string[];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mvpb-init-"));
  lines = [];
  process.exitCode = undefined;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const run = (...args: string[]) =>
  buildProgram({ root, out: (l) => lines.push(l) }).parseAsync(["node", "mvpb", ...args]);

test("init writes the plugin, roles, reviewer subagent and workspace instructions", async () => {
  await run("init");
  const has = (p: string) => existsSync(join(root, p));
  expect(has(".claude/skills/mvpb/.claude-plugin/plugin.json")).toBe(true);
  for (const c of ["start", "approve", "continue", "status", "review"]) {
    expect(has(`.claude/skills/mvpb/skills/${c}/SKILL.md`)).toBe(true);
  }
  expect(has(".claude/skills/mvpb/roles/coder.md")).toBe(true);
  expect(has(".claude/agents/mvpb-reviewer.md")).toBe(true);
  expect(has("AGENTS.md")).toBe(true);
  expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toContain("@AGENTS.md");
  expect(loadState(root).step).toBe("intake");

  const plugin = JSON.parse(readFileSync(join(root, ".claude/skills/mvpb/.claude-plugin/plugin.json"), "utf8"));
  expect(plugin.name).toBe("mvpb");
});

test("commands are user-only and the reviewer is read-only", async () => {
  await run("init");
  for (const c of ["start", "approve", "continue", "status", "review"]) {
    const t = readFileSync(join(root, `.claude/skills/mvpb/skills/${c}/SKILL.md`), "utf8");
    expect(t).toContain("disable-model-invocation: true");
  }
  const reviewer = readFileSync(join(root, ".claude/agents/mvpb-reviewer.md"), "utf8");
  const toolsLine = reviewer.split("\n").find((l) => l.startsWith("tools:"));
  expect(toolsLine).toBe("tools: Read, Glob, Grep");
});

test("no file contains a token or credential", async () => {
  await run("init");
  const all = ["AGENTS.md", ".claude/skills/mvpb/roles/coder.md"]
    .map((p) => readFileSync(join(root, p), "utf8"))
    .join("\n");
  expect(all).not.toMatch(/ghp_|gho_|Ov23li/);
});

test("refuses a non-empty folder, but regenerates inside an existing workspace", async () => {
  writeFileSync(join(root, "stray.txt"), "x");
  await expect(run("init")).rejects.toThrow(/not empty/);
  rmSync(join(root, "stray.txt"));

  await run("init");
  const before = loadState(root).buildId;
  writeFileSync(join(root, "AGENTS.md"), "tampered");
  await run("init");
  expect(lines.at(-1)).toContain("regenerated");
  expect(loadState(root).buildId).toBe(before);
  expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("MVP Builder workspace");
});

test("stub end to end: init, next, produce the output, done, next", async () => {
  await run("init");
  await run("next", "--json");
  const n = JSON.parse(lines.at(-1)!);
  expect(n).toMatchObject({ step: "intake", role: "interviewer" });

  for (const out of n.outputs as string[]) {
    put(root, out, out.endsWith("product-spec.json") ? validSpec : "Build a tracker.");
  }
  await run("done", "intake");
  expect(lines.at(-1)).toBe("OK. Next: plan");
  await run("next", "--json");
  expect(JSON.parse(lines.at(-1)!)).toMatchObject({ step: "plan" });
});
