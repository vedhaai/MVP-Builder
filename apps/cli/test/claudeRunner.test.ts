import { describe, expect, test } from "vitest";
import { ClaudeHeadless, agentEnv, claudeArgs, classifyClaudeOutput } from "../src/claudeRunner.js";

const result = (o: Record<string, unknown>) => JSON.stringify({ type: "result", ...o });

describe("claude headless runner", () => {
  test("a successful result carries its cost", () => {
    const r = classifyClaudeOutput(result({ subtype: "success", is_error: false, result: "done", total_cost_usd: 0.42 }), "", 0);
    expect(r).toEqual({ ok: true, text: "done", costUsd: 0.42 });
  });

  test("error kinds are told apart", () => {
    const err = (message: string, code = 1) => classifyClaudeOutput(result({ subtype: "success", is_error: true, result: message }), "", code).error;
    expect(err("API Error: Repeated 529 Overloaded errors")).toMatchObject({ kind: "overloaded" });
    expect(err("API Error: 500 Internal server error")).toMatchObject({ kind: "overloaded" });
    expect(err("API Error: 429 rate limit exceeded, retry-after: 30")).toEqual({ kind: "rate_limit", retryAfterMs: 30_000 });
    expect(err("API Error: 429 rate limit exceeded")).toMatchObject({ kind: "spend_cap" });
    expect(err("You have reached your workspace spend limit")).toMatchObject({ kind: "spend_cap" });
    expect(err("401 invalid x-api-key")).toMatchObject({ kind: "auth" });
    expect(err("something odd")).toMatchObject({ kind: "failed" });
  });

  test("running out of turns is a failure with the reason, and the spend still counts", () => {
    const r = classifyClaudeOutput(result({ subtype: "error_max_turns", is_error: true, errors: [], total_cost_usd: 1.5 }), "", 1);
    expect(r.ok).toBe(false);
    expect(r.costUsd).toBe(1.5);
    expect(r.error).toMatchObject({ kind: "failed" });
  });

  test("output that is not JSON still gives a usable failure", () => {
    expect(classifyClaudeOutput("", "boom", 1)).toMatchObject({ ok: false, text: "boom" });
    expect(classifyClaudeOutput("plain", "", 0)).toMatchObject({ ok: true });
  });

  test("the agent runs read-only on credentials and with an allow-list, never skipping permissions", () => {
    const args = claudeArgs("do it", 20);
    expect(args).toContain("dontAsk");
    expect(args.join(" ")).not.toContain("dangerously");
    expect(args).not.toContain("bypassPermissions");
    expect(args).toContain("Bash(mvpb *)");
    expect(args).not.toContain("Bash(curl *)");
  });

  test("the agent's environment keeps the API key but drops other logins and git tokens", () => {
    const env = agentEnv({ ANTHROPIC_API_KEY: "k", GITHUB_TOKEN: "g", GH_TOKEN: "g", CLAUDE_CODE_OAUTH_TOKEN: "o", ANTHROPIC_AUTH_TOKEN: "a", AZURE_CLIENT_SECRET: "s", PATH: "/bin" });
    expect(env).toEqual({ ANTHROPIC_API_KEY: "k", PATH: "/bin" });
  });

  test("it refuses to start without an API key", async () => {
    expect(() => ClaudeHeadless.requireApiKey({})).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => new ClaudeHeadless({}).run("x", { cwd: ".", maxTurns: 1 })).toThrow(/subscription/);
  });
});
