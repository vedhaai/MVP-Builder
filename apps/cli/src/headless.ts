/**
 * Headless runners for the agents other than Claude Code: Codex (`codex exec`) and Gemini CLI
 * (`gemini -p`). API-key authentication only, like Claude (docs/DECISIONS.md). Neither reports a
 * cost, so `--max-budget-usd` cannot stop them. Flags and error wording are from each tool's docs
 * and unverified against a live run; classification reuses the tested text classifier.
 */
import { spawn } from "node:child_process";
import type { AgentResult, AgentRunner } from "./autopilot.js";
import { agentEnv, classifyError } from "./claudeRunner.js";
import { isAgentId, type AgentId } from "./agents.js";
import { CREW_DIR } from "./crewai.js";
import type { LocalModel } from "./ollama.js";

/** Environment the agent gets: its own API key, no other logins, no git or cloud tokens. */
export const scrubEnv = agentEnv;

export function codexArgs(prompt: string, model?: string): string[] {
  return [
    "exec", "--sandbox", "workspace-write", "-c", "sandbox_workspace_write.network_access=true", "--skip-git-repo-check",
    // --oss runs Codex against a local Ollama server
    ...(model ? ["--oss", "--local-provider", "ollama", "-m", model] : []),
    prompt,
  ];
}

export const GEMINI_ALLOWED_TOOLS = [
  "read_file", "write_file", "replace", "glob", "search_file_content", "list_directory",
  "run_shell_command(mvpb)", "run_shell_command(git)", "run_shell_command(pnpm)", "run_shell_command(npm)",
  "run_shell_command(npx)", "run_shell_command(node)", "run_shell_command(ls)", "run_shell_command(mkdir)", "run_shell_command(cat)",
  ...["python", "python3", "pip", "pytest", "uv", "dotnet", "go", "cargo", "mvn", "gradle", "bundle", "rails", "composer", "php", "docker", "yarn", "bun"].map((c) => `run_shell_command(${c})`),
];

export function geminiArgs(prompt: string): string[] {
  return ["-p", prompt, "--allowed-tools", ...GEMINI_ALLOWED_TOOLS];
}

/** Plain-text output: exit 0 is success; otherwise the message is classified the same way as Claude's. */
export function classifyPlainOutput(stdout: string, stderr: string, exitCode: number): AgentResult {
  if (exitCode === 0) return { ok: true, text: stdout.trim() };
  const message = (stderr.trim() || stdout.trim() || `exit code ${exitCode}`).slice(-2000);
  return { ok: false, text: message, error: classifyError(message) };
}

interface Profile {
  label: string;
  command: string;
  keyVars: string[];
  args(prompt: string): string[];
  /** Extra environment for one run (CrewAI takes the prompt this way, so no shell quoting is involved). */
  env?(prompt: string): NodeJS.ProcessEnv;
}

export const crewArgs = (): string[] => [`${CREW_DIR}/mvpb_crew.py`];

const PROFILES: Record<Exclude<AgentId, "claude" | "cursor" | "copilot" | "continue">, Profile> = {
  codex: { label: "Codex", command: "codex", keyVars: ["OPENAI_API_KEY", "CODEX_API_KEY"], args: codexArgs },
  gemini: { label: "Gemini CLI", command: "gemini", keyVars: ["GEMINI_API_KEY"], args: geminiArgs },
  crewai: {
    label: "CrewAI",
    command: process.platform === "win32" ? "python" : "python3",
    // Any provider CrewAI can use: the key must match MVPB_CREW_MODEL (default gpt-4o, so OpenAI).
    keyVars: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY"],
    args: crewArgs,
    env: (prompt) => ({ MVPB_CREW_PROMPT: prompt }),
  },
};

export type HeadlessId = keyof typeof PROFILES;
export const headlessIds = Object.keys(PROFILES) as HeadlessId[];
export const hasHeadless = (id: string): id is HeadlessId => isAgentId(id) && id in PROFILES;

export class PlainHeadless implements AgentRunner {
  private readonly p: Profile;
  constructor(private readonly id: HeadlessId, private readonly env: NodeJS.ProcessEnv = process.env, command?: string, private readonly local?: LocalModel) {
    this.p = { ...PROFILES[id], ...(command ? { command } : {}) };
  }

  static requireApiKey(id: HeadlessId, env: NodeJS.ProcessEnv = process.env): void {
    const p = PROFILES[id];
    if (!p.keyVars.some((k) => env[k])) {
      throw new Error(`mvpb run with ${p.label} needs ${p.keyVars.join(" or ")} (your own API key). Autopilot does not use a ${p.label} subscription login. Set the variable and run it again.`);
    }
  }

  run(prompt: string, opts: { cwd: string; maxTurns: number }): Promise<AgentResult> {
    return new Promise((resolve) => {
      const args = this.local && this.id === "codex" ? codexArgs(prompt, this.local.model) : this.p.args(prompt);
      const child = spawn(this.p.command, args, {
        cwd: opts.cwd,
        env: { ...scrubEnv(this.env), ...(this.p.env?.(prompt) ?? {}), ...(this.local ? { OLLAMA_HOST: this.local.host } : {}) },
        shell: process.platform === "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.stderr.on("data", (d: Buffer) => (err += d.toString()));
      child.on("error", (e) => resolve({ ok: false, text: e.message, error: { kind: "failed", message: `could not start ${this.p.command}: ${e.message}` } }));
      child.on("close", (code) => resolve(classifyPlainOutput(out, err, code ?? 1)));
    });
  }
}
