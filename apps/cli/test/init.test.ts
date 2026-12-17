import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("init writes the /mvpb:* commands, roles, reviewer subagent and workspace instructions", async () => {
  await run("init");
  const has = (p: string) => existsSync(join(root, p));
  for (const c of ["start", "approve", "continue", "autopilot", "status", "review"]) {
    expect(has(`.claude/commands/mvpb/${c}.md`)).toBe(true);
  }
  expect(has(".claude/skills/mvpb/roles/coder.md")).toBe(true);
  expect(has(".claude/agents/mvpb-reviewer.md")).toBe(true);
  expect(has(".claude/skills/mvpb/design-inspiration.md")).toBe(true);
  expect(has(".claude/skills/mvpb/design-craft.md")).toBe(true);
  expect(has(".claude/skills/mvpb/design-skills.md")).toBe(true);
  expect(has("AGENTS.md")).toBe(true);
  expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toContain("@AGENTS.md");
  expect(loadState(root).step).toBe("intake");
});

test("commands are user-only and the reviewer is read-only", async () => {
  await run("init");
  for (const c of ["start", "approve", "continue", "autopilot", "status", "review"]) {
    const t = readFileSync(join(root, `.claude/commands/mvpb/${c}.md`), "utf8");
    expect(t).toContain("disable-model-invocation: true");
  }
  const reviewer = readFileSync(join(root, ".claude/agents/mvpb-reviewer.md"), "utf8");
  const toolsLine = reviewer.split("\n").find((l) => l.startsWith("tools:"));
  expect(toolsLine).toBe("tools: Read, Glob, Grep");
});

test("/mvpb:autopilot runs mvpb run in the background with the login flag and never approves for the user", async () => {
  await run("init");
  const t = readFileSync(join(root, ".claude/commands/mvpb/autopilot.md"), "utf8");
  expect(t).toContain("mvpb run --claude-login --accept-setup-defaults --wait-for-approval");
  expect(t).toContain("APPROVAL NEEDED");
  expect(t).toContain("run_in_background: true");
  expect(t).toContain("$ARGUMENTS");
  expect(t).toContain("in their own terminal");
  expect(t).toContain("never ask for tokens");
  // what went wrong in a real run: the chat agent started a second workspace and edited files itself
  expect(t).toContain("Do not start a new workspace");
  expect(t).toContain("React, Node/Express and PostgreSQL by default");
});

test("heavy roles run in fresh subagents and the loop carries on by itself, with no /clear step", async () => {
  await run("init");
  for (const a of ["mvpb-coder", "mvpb-designer", "mvpb-story-planner", "mvpb-tester"]) {
    const t = readFileSync(join(root, `.claude/agents/${a}.md`), "utf8");
    expect(t).toContain(`name: ${a}`);
    expect(t.split("\n").some((l) => l.startsWith("tools:"))).toBe(false); // inherits the tools it needs
    expect(t).toContain("clean context");
  }
  for (const c of ["start", "continue"]) {
    const t = readFileSync(join(root, `.claude/commands/mvpb/${c}.md`), "utf8");
    for (const a of ["mvpb-coder", "mvpb-designer", "mvpb-story-planner", "mvpb-tester", "mvpb-reviewer"]) expect(t).toContain(a);
    expect(t).not.toContain("/clear");
    expect(t).toContain("without waiting for the user");
    expect(t).toContain("awaiting merge");
  }
});

test("no file contains a token or credential", async () => {
  await run("init");
  const all = ["AGENTS.md", ".claude/skills/mvpb/roles/coder.md"]
    .map((p) => readFileSync(join(root, p), "utf8"))
    .join("\n");
  expect(all).not.toMatch(/ghp_|gho_|Ov23li/);
});

test("init accepts a non-empty folder and reports what is in it; re-init regenerates", async () => {
  writeFileSync(join(root, "notes.txt"), "x");
  writeFileSync(join(root, "app.ts"), "export {}");
  await run("init");
  expect(loadState(root).step).toBe("intake");
  expect(lines.join("\n")).toContain("Existing code found");
  expect(lines.join("\n")).toContain("notes.txt");
  rmSync(join(root, "notes.txt"));
  rmSync(join(root, "app.ts"));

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

test("init lets every agent run the workflow without prompts, keeps existing settings, and blocks push and teardown", async () => {
  await run("init", "--agent", "all");
  const file = join(root, ".claude", "settings.json");
  writeFileSync(file, JSON.stringify({ permissions: { allow: ["Bash(ls)"], deny: ["Bash(curl *)"] }, model: "x" }));
  await run("init", "--agent", "all");
  await run("init", "--agent", "all");
  const s = JSON.parse(readFileSync(file, "utf8"));
  expect(s.model).toBe("x");
  expect(s.permissions.defaultMode).toBe("acceptEdits");
  expect(s.permissions.allow).toContain("Bash(ls)");
  expect(s.permissions.allow.filter((a: string) => a === "Bash(mvpb *)")).toHaveLength(1);
  expect(s.permissions.allow).toContain("Bash(pnpm *)");
  expect(s.permissions.deny).toEqual(expect.arrayContaining(["Bash(curl *)", "Bash(git push *)", "Bash(mvpb destroy *)"]));
  expect(s.permissions.allow).not.toContain("Bash(git push *)");
  const read = (p: string) => JSON.parse(readFileSync(join(root, p), "utf8"));
  expect(read(".gemini/settings.json").general.defaultApprovalMode).toBe("auto_edit");
  expect(read(".gemini/settings.json").tools.allowed).toContain("run_shell_command(mvpb)");
  expect(read(".cursor/cli.json").permissions.allow).toContain("Write(**)");
  expect(read(".vscode/settings.json")["chat.tools.edits.autoApprove"]["**"]).toBe(true);
  expect(read(".vscode/settings.json")["chat.tools.terminal.autoApprove"]["git push"]).toBe(false);
});

test("scan classifies empty, code and other files; our own files are ignored", async () => {
  await run("scan", "--json");
  expect(JSON.parse(lines.at(-1)!).kind).toBe("empty");
  await run("init");
  await run("scan", "--json");
  expect(JSON.parse(lines.at(-1)!).kind).toBe("empty");
  writeFileSync(join(root, "photo.png"), "x");
  await run("scan", "--json");
  expect(JSON.parse(lines.at(-1)!).kind).toBe("files");
  mkdirSync(join(root, "api"));
  writeFileSync(join(root, "api", "package.json"), "{}");
  await run("scan", "--json");
  const r = JSON.parse(lines.at(-1)!);
  expect(r.kind).toBe("code");
  expect(r.projects[0].path).toBe("api");
  expect(r.other[0].path).toBe("photo.png");
});

test("/mvpb:start reviews the folder before building", async () => {
  await run("init");
  const t = readFileSync(join(root, ".claude/commands/mvpb/start.md"), "utf8");
  expect(t).toContain("mvpb scan --json");
  expect(t).toContain("continue this project");
  expect(t).toContain("Never delete anything without a clear yes");
  expect(t).toContain("that file IS the requirement");
});
