import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { agentSpec } from "../src/agents.js";
import { agentPrompt } from "../src/autopilot.js";
import { PlainHeadless, classifyPlainOutput, codexArgs, crewArgs, geminiArgs, hasHeadless, scrubEnv } from "../src/headless.js";
import { initWorkspace } from "../src/init.js";

let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), "mvpb-agents-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));
const read = (p: string) => readFileSync(join(root, p), "utf8");

test("each agent gets its own command files, shared roles and no Claude-only paths", () => {
  const cases: [string, string[]][] = [
    ["codex", [".agents/skills/mvpb-start/SKILL.md", ".agents/skills/mvpb-continue/SKILL.md"]],
    ["gemini", [".gemini/commands/mvpb/start.toml", "GEMINI.md"]],
    ["cursor", [".cursor/commands/mvpb-start.md", ".cursor/commands/mvpb-review.md"]],
    ["copilot", [".github/prompts/mvpb-start.prompt.md", ".github/copilot-instructions.md"]],
    ["continue", [".continue/prompts/mvpb-start.md", ".continue/rules/mvpb.md"]],
  ];
  for (const [agent, files] of cases) {
    const dir = join(root, agent);
    initWorkspace(dir, agent);
    for (const f of [...files, ".agents/mvpb/roles/coder.md", ".agents/mvpb/design-craft.md", ".agents/mvpb/design-skills.md","AGENTS.md"]) {
      expect(existsSync(join(dir, f)), `${agent}: ${f}`).toBe(true);
    }
    expect(existsSync(join(dir, ".claude"))).toBe(false);
    const agentsMd = readFileSync(join(dir, "AGENTS.md"), "utf8");
    expect(agentsMd).toContain(".agents/mvpb/roles/");
    expect(agentsMd).not.toContain(".claude/");
    expect(readFileSync(join(dir, ".agents/mvpb/roles/reviewer.md"), "utf8")).not.toContain("mvpb-reviewer");
  }
  expect(read("gemini/.gemini/commands/mvpb/start.toml")).toContain("{{args}}");
  expect(read("gemini/GEMINI.md")).toContain("@./AGENTS.md");
  expect(read("codex/AGENTS.md")).toContain("$mvpb-start");
  expect(read("cursor/AGENTS.md")).toContain("/mvpb-start");
  expect(read("copilot/.github/prompts/mvpb-start.prompt.md")).toContain("agent: agent");
  expect(read("continue/.continue/prompts/mvpb-start.md")).toContain("invokable: true");
});

test("continue gets short strict rules for small models", () => {
  initWorkspace(root, "continue");
  const rules = read(".continue/rules/mvpb-local-model.md");
  expect(rules).toContain("alwaysApply: true");
  expect(rules).toContain("mvpb schema <name> --example");
  expect(rules).toContain("file tools");
  expect(rules).toContain("no \"skill\"");
  expect(rules).toContain("Do not build the product yourself");
  expect(rules.length).toBeLessThan(3600);
});

test("continue with a local model writes an Ollama model block", () => {
  initWorkspace(root, "continue", { host: "http://localhost:11434", model: "llama3.1:8b" });
  const yaml = read(".continue/models/mvpb-ollama.yaml");
  expect(yaml).toContain("provider: ollama");
  expect(yaml).toContain("model: llama3.1:8b");
  expect(yaml).toContain("apiBase: http://localhost:11434");
});

test("claude stays the default and unknown agents are refused", () => {
  initWorkspace(root);
  expect(existsSync(join(root, ".claude/commands/mvpb/start.md"))).toBe(true);
  expect(() => agentSpec("vim")).toThrow(/Unknown agent/);
});

test("the autopilot prompt points at the agent's own role files and skips the subagent hint", () => {
  const n = { kind: "step", step: "wave-review", role: "reviewer", wave: 1, outputs: [] } as never;
  const p = agentPrompt(n, undefined, ".agents/mvpb", false);
  expect(p).toContain(".agents/mvpb/roles/reviewer.md");
  expect(p).not.toContain("subagent");
  expect(agentPrompt(n, undefined)).toContain("mvpb-reviewer");
  expect(p).toContain("git -C <repo-folder>"); // no `cd` + git: Claude Code refuses that combination unattended
  expect(p).toContain("Never run it twice without a new commit"); // blind retries only burn the story's attempts
});

test("headless runners: args, env scrubbing, API key required, error classification", () => {
  expect(codexArgs("do it")).toContain("workspace-write");
  expect(codexArgs("do it", undefined, false, {})).toContain("sandbox_workspace_write.network_access=true");
  expect(codexArgs("do it", undefined, false, { MVPB_CODEX_NETWORK: "0" })).toContain("sandbox_workspace_write.network_access=false");
  expect(geminiArgs("do it").slice(0, 2)).toEqual(["-p", "do it"]);
  expect(scrubEnv({ GITHUB_TOKEN: "x", OPENAI_API_KEY: "k" })).toEqual({ OPENAI_API_KEY: "k" });
  expect(() => PlainHeadless.requireApiKey("codex", {})).toThrow(/OPENAI_API_KEY/);
  expect(() => PlainHeadless.requireApiKey("gemini", { GEMINI_API_KEY: "k" })).not.toThrow();
  expect(classifyPlainOutput("done", "", 0)).toEqual({ ok: true, text: "done" });
  expect(classifyPlainOutput("", "401 invalid api key", 1).error).toMatchObject({ kind: "auth" });
  expect(classifyPlainOutput("", "429 too many requests", 1).error).toMatchObject({ kind: "spend_cap" });
});

test("crewai gets a runner script, requirements and the shared roles", () => {
  initWorkspace(root, "crewai");
  for (const f of [".crewai/mvpb_crew.py", ".crewai/requirements.txt", ".agents/mvpb/roles/coder.md", "AGENTS.md"]) {
    expect(existsSync(join(root, f)), f).toBe(true);
  }
  expect(existsSync(join(root, ".claude"))).toBe(false);
  expect(read("AGENTS.md")).toContain("mvpb run --agent crewai");
  expect(read(".crewai/requirements.txt")).toContain("crewai");
  expect(hasHeadless("crewai")).toBe(true);
  expect(crewArgs()).toEqual([".crewai/mvpb_crew.py"]);
});

test("init with no agent works in every agent at once", () => {
  initWorkspace(root, "all");
  for (const f of [
    ".claude/commands/mvpb/start.md", ".claude/agents/mvpb-reviewer.md",
    ".agents/skills/mvpb-start/SKILL.md", ".gemini/commands/mvpb/start.toml", ".cursor/commands/mvpb-start.md",
    ".github/prompts/mvpb-start.prompt.md", ".continue/prompts/mvpb-start.md", ".crewai/mvpb_crew.py",
    ".agents/mvpb/roles/coder.md", "AGENTS.md", "CLAUDE.md", "GEMINI.md",
  ]) expect(existsSync(join(root, f)), f).toBe(true);
  // AGENTS.md is the shared text, and Claude Code imports it; both role folders exist.
  expect(read("AGENTS.md")).toContain(".agents/mvpb/roles/");
  expect(read("CLAUDE.md")).toContain("@AGENTS.md");
  expect(existsSync(join(root, ".claude/skills/mvpb/roles/coder.md"))).toBe(true);
});

test("every agent with chat commands gets an autopilot command that only asks for the two approvals", () => {
  const files: Record<string, string> = {
    codex: ".agents/skills/mvpb-autopilot/SKILL.md",
    gemini: ".gemini/commands/mvpb/autopilot.toml",
    cursor: ".cursor/commands/mvpb-autopilot.md",
    copilot: ".github/prompts/mvpb-autopilot.prompt.md",
    continue: ".continue/prompts/mvpb-autopilot.md",
  };
  for (const [agent, file] of Object.entries(files)) {
    const dir = join(root, agent);
    initWorkspace(dir, agent);
    const t = readFileSync(join(dir, file), "utf8");
    expect(t, agent).toContain("the plan approval and the design approval");
    expect(t, agent).toContain("in their own terminal");
    expect(t, agent).toContain("never ask for tokens");
    if (agent === "codex" || agent === "gemini") {
      // headless agents: the command starts `mvpb run` detached with their own sign-in and waits for the approvals
      expect(t, agent).toContain(`mvpb run --agent ${agent} --login --accept-setup-defaults --wait-for-approval`);
      expect(t, agent).toContain("mvpb-autopilot.log");
      expect(t, agent).toContain("Do not start a new workspace");
    } else {
      // no headless mode: the same promise inside the chat session
      expect(t, agent).toContain("mvpb setup defaults");
      expect(t, agent).toContain("mvpb next --json");
      expect(t, agent).not.toContain("mvpb run");
    }
    if (agent !== "gemini") expect(readFileSync(join(dir, "AGENTS.md"), "utf8"), agent).not.toContain("/mvpb:autopilot");
  }
  expect(readFileSync(join(root, "gemini", files["gemini"]!), "utf8")).toContain("{{args}}");
});

test("login mode withholds the agent's API key so it cannot win over the sign-in", () => {
  const env = { OPENAI_API_KEY: "k", CODEX_API_KEY: "c", GEMINI_API_KEY: "g", HOME: "/h", PATH: "/bin" };
  expect(scrubEnv(env, { withhold: ["OPENAI_API_KEY", "CODEX_API_KEY"] })).toEqual({ GEMINI_API_KEY: "g", HOME: "/h", PATH: "/bin" });
  expect(scrubEnv(env)).toEqual(env);
  // CrewAI has no sign-in: --login is refused at the command, and the plain runner still needs its key
  expect(() => PlainHeadless.requireApiKey("codex", {})).toThrow(/--login/);
});
