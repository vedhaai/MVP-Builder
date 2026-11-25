/**
 * The real agent for autopilot: Claude Code in headless mode (`claude -p`), API-key auth ONLY
 * (decision of 2026-11-25 in docs/DECISIONS.md). Facts from the Claude Code docs; the exact JSON
 * keys and error wording are unverified against a live run, so parsing is defensive and the
 * classification is a pure function with tests.
 */
import { spawn } from "node:child_process";
import type { AgentError, AgentResult, AgentRunner } from "./autopilot.js";

export const ALLOWED_TOOLS = [
  "Read", "Edit", "Write", "Glob", "Grep", "Task",
  "Bash(mvpb *)", "Bash(git *)", "Bash(pnpm *)", "Bash(npm *)", "Bash(npx *)", "Bash(node *)",
  "Bash(ls *)", "Bash(mkdir *)", "Bash(cat *)",
];

/** The environment the agent gets: the API key and nothing that logs in some other way or holds a git token. */
export function agentEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (/^(ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|GITHUB_TOKEN|GH_TOKEN|AZURE_.*|MVPB_.*TOKEN.*)$/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

export function claudeArgs(prompt: string, maxTurns: number): string[] {
  return [
    "-p", prompt,
    "--output-format", "json",
    "--max-turns", String(maxTurns),
    "--permission-mode", "dontAsk",
    "--permission-prompts", "none",
    "--allowedTools", ...ALLOWED_TOOLS,
  ];
}

/** Turns what Claude Code printed into a result. Pure, so it can be tested without an API. */
export function classifyClaudeOutput(stdout: string, stderr: string, exitCode: number): AgentResult {
  let json: Record<string, unknown> | undefined;
  const at = stdout.indexOf("{");
  if (at >= 0) {
    try {
      json = JSON.parse(stdout.slice(at)) as Record<string, unknown>;
    } catch {
      json = undefined;
    }
  }
  const cost = typeof json?.["total_cost_usd"] === "number" ? (json["total_cost_usd"] as number) : undefined;
  const isError = json ? json["is_error"] === true || (typeof json["subtype"] === "string" && json["subtype"] !== "success") : exitCode !== 0;
  const errors = Array.isArray(json?.["errors"]) ? (json["errors"] as unknown[]).map(String).join("; ") : "";
  const text = (typeof json?.["result"] === "string" ? (json["result"] as string) : "") || errors || stdout.trim() || stderr.trim();
  if (!isError && exitCode === 0) return { ok: true, text, ...(cost !== undefined ? { costUsd: cost } : {}) };
  const subtype = typeof json?.["subtype"] === "string" ? (json["subtype"] as string) : "";
  const message = (text || subtype || `exit code ${exitCode}`).trim();
  return { ok: false, text: message, ...(cost !== undefined ? { costUsd: cost } : {}), error: classifyError(message, subtype) };
}

export function classifyError(message: string, subtype = ""): AgentError {
  const m = message.toLowerCase();
  if (/invalid x-api-key|authentication|unauthorized|\b401\b|api key/.test(m) && !/rate/.test(m)) return { kind: "auth", message };
  if (/spend limit|usage limit|credit balance|billing|quota|budget/.test(m) && !/retry-after/.test(m)) return { kind: "spend_cap", message };
  if (/\b429\b|rate.?limit|too many requests/.test(m)) {
    const after = /retry-after[^0-9]{0,6}(\d+)/.exec(m) ?? /retry (?:in|after) (\d+) ?s/.exec(m);
    // a 429 that names no wait is a limit we cannot wait out reliably: treat it as the spend cap
    return after ? { kind: "rate_limit", retryAfterMs: Number(after[1]) * 1000 } : { kind: "spend_cap", message };
  }
  if (/\b529\b|overloaded|\b5\d\d\b|server error|internal server|bad gateway|unavailable|timed? out|econnreset/.test(m)) return { kind: "overloaded", message };
  if (subtype === "error_max_turns") return { kind: "failed", message: `ran out of turns. ${message}` };
  return { kind: "failed", message };
}

export class ClaudeHeadless implements AgentRunner {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env, private readonly command = "claude") {}

  static requireApiKey(env: NodeJS.ProcessEnv = process.env): void {
    if (!env["ANTHROPIC_API_KEY"]) {
      throw new Error(
        "mvpb run needs ANTHROPIC_API_KEY (your own key from the Anthropic Console). Autopilot does not use a Claude subscription login. Set the variable and run it again.",
      );
    }
  }

  run(prompt: string, opts: { cwd: string; maxTurns: number }): Promise<AgentResult> {
    ClaudeHeadless.requireApiKey(this.env);
    return new Promise((resolve) => {
      const child = spawn(this.command, claudeArgs(prompt, opts.maxTurns), {
        cwd: opts.cwd,
        env: agentEnv(this.env),
        shell: process.platform === "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.stderr.on("data", (d: Buffer) => (err += d.toString()));
      child.on("error", (e) => resolve({ ok: false, text: e.message, error: { kind: "failed", message: `could not start ${this.command}: ${e.message}` } }));
      child.on("close", (code) => resolve(classifyClaudeOutput(out, err, code ?? 1)));
    });
  }
}
