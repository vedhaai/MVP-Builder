import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { findClaudeBinary, ClaudeHeadless, agentEnv, claudeArgs, claudeSettings, ALLOWED_TOOLS, DENIED_TOOLS, classifyClaudeOutput, parseResetTime, classifyError } from "../src/claudeRunner.js";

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

  test("a usage limit that says when it resets is a usage_limit with that time; one that does not stays a spend cap", () => {
    const now = Date.UTC(2026, 10, 26, 10, 0, 0);
    expect(parseResetTime("Claude usage limit reached|1800000000", now)).toBe(1_800_000_000_000);
    expect(parseResetTime("You will regain access on 2026-12-01 at 00:00 UTC.", now)).toBe(Date.UTC(2026, 11, 1));
    expect(parseResetTime("Usage limit reached. Resets in 2h 14m", now)).toBe(now + (2 * 60 + 14) * 60_000);
    expect(parseResetTime("limit will reset, try again in 45 minutes", now)).toBe(now + 45 * 60_000);
    const at = parseResetTime("Your limit resets at 3pm", now)!;
    expect(new Date(at).getHours()).toBe(15);
    expect(at).toBeGreaterThan(now);
    expect(parseResetTime("regain access on 2020-01-01 at 00:00 UTC", now)).toBeUndefined(); // in the past
    expect(parseResetTime("something odd", now)).toBeUndefined();
    const r = classifyClaudeOutput(result({ subtype: "success", is_error: true, result: "You have reached your specified API usage limits. You will regain access on 2999-01-01 at 00:00 UTC." }), "", 1);
    expect(r.error).toMatchObject({ kind: "usage_limit", resetAt: Date.UTC(2999, 0, 1) });
    expect(classifyClaudeOutput(result({ subtype: "success", is_error: true, result: "You have reached your workspace spend limit" }), "", 1).error).toMatchObject({ kind: "spend_cap" });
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
    const args = claudeArgs("do it", 20, "s.json");
    expect(args).toContain("dontAsk");
    expect(args.join(" ")).not.toContain("dangerously");
    expect(args).not.toContain("bypassPermissions");
    expect(args.slice(args.indexOf("--settings"))).toEqual(["--settings", "s.json"]);
    expect(claudeSettings().permissions.allow).toContain("Bash(mvpb *)");
    expect(claudeSettings().permissions.allow).not.toContain("Bash(curl *)");
  });

  test("the agent's environment keeps the API key but drops other logins and git tokens", () => {
    const env = agentEnv({ ANTHROPIC_API_KEY: "k", GITHUB_TOKEN: "g", GH_TOKEN: "g", CLAUDE_CODE_OAUTH_TOKEN: "o", ANTHROPIC_AUTH_TOKEN: "a", AZURE_CLIENT_SECRET: "s", PATH: "/bin" });
    expect(env).toEqual({ ANTHROPIC_API_KEY: "k", PATH: "/bin" });
  });

  test("registry, cloud and git-auth credentials never reach the agent", () => {
    const env = agentEnv({ OPENAI_API_KEY: "k", NPM_TOKEN: "n", NODE_AUTH_TOKEN: "n", AWS_SECRET_ACCESS_KEY: "a", GIT_ASKPASS: "x", GIT_CONFIG_COUNT: "1", GOOGLE_APPLICATION_CREDENTIALS: "f", HOME: "/h" });
    expect(env).toEqual({ OPENAI_API_KEY: "k", HOME: "/h" });
  });

  test("only the API key and what a shell needs reach the agent; unknown secrets stay behind", () => {
    const env = agentEnv({
      ANTHROPIC_API_KEY: "k", PATH: "/bin", HOME: "/h", LC_ALL: "C", "ProgramFiles(x86)": "C:p",
      STRIPE_SECRET_KEY: "s", DATABASE_URL: "postgres://u:p@h/db", SSH_AUTH_SOCK: "/s", HF_TOKEN: "t", PGPASSWORD: "p", DOCKER_CONFIG: "/d", NODE_OPTIONS: "--require x",
    });
    expect(env).toEqual({ ANTHROPIC_API_KEY: "k", PATH: "/bin", HOME: "/h", LC_ALL: "C", "ProgramFiles(x86)": "C:p" });
  });

  test("MVPB_AGENT_ENV_PASS passes a named variable on purpose, but never a login or token", () => {
    const env = agentEnv({ MVPB_AGENT_ENV_PASS: "DATABASE_URL, github_token, SSH_AUTH_SOCK", DATABASE_URL: "d", GITHUB_TOKEN: "g", SSH_AUTH_SOCK: "/s", OTHER: "o" });
    expect(env).toEqual({ DATABASE_URL: "d" });
  });

  test("publishing, git remotes and config, and teardown are denied to the agent whatever is allowed", () => {
    const denied = claudeSettings().permissions.deny;
    expect(denied).toEqual(expect.arrayContaining(["Bash(git push *)", "Bash(git config *)", "Bash(git remote *)", "Bash(npm publish *)", "Bash(pnpm publish *)", "Bash(mvpb destroy *)", "Bash(rm -rf *)"]));
  });

  test("login mode withholds the API key, keeps the setup-token, and still blocks other logins", () => {
    const env = agentEnv(
      { ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "a", ANTHROPIC_BASE_URL: "http://x", CLAUDE_CODE_OAUTH_TOKEN: "o", GITHUB_TOKEN: "g", AWS_SECRET_ACCESS_KEY: "s", HOME: "/h", PATH: "/bin" },
      { claudeLogin: true },
    );
    expect(env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "o", HOME: "/h", PATH: "/bin" });
  });

  test("login mode is opt-in: without it the setup-token stays blocked and the key is passed", () => {
    expect(agentEnv({ ANTHROPIC_API_KEY: "k", CLAUDE_CODE_OAUTH_TOKEN: "o" })).toEqual({ ANTHROPIC_API_KEY: "k" });
  });

  test("login mode does not need an API key", () => {
    const p = new ClaudeHeadless({}, "definitely-not-a-real-command-mvpb", undefined, true).run("x", { cwd: ".", maxTurns: 1 });
    expect(p).toBeInstanceOf(Promise);
  });

  test("on Windows the agent runs commands through PowerShell, so mvpb and the toolchain are allowed there too, and the denials follow", () => {
    const { allow: allowed, deny: denied } = claudeSettings().permissions;
    expect(allowed).toEqual(expect.arrayContaining(["Bash(mvpb *)", "PowerShell(mvpb *)", "PowerShell(git *)", "PowerShell(pnpm *)", "PowerShell(docker *)"]));
    expect(denied).toEqual(expect.arrayContaining(["PowerShell(git push *)", "PowerShell(git config *)", "PowerShell(npm publish *)", "PowerShell(mvpb destroy *)", "PowerShell(Remove-Item -Recurse *)", "PowerShell(rm -r *)"]));
    // every allowed shell prefix is a command, never a bare wildcard
    expect(allowed).not.toContain("PowerShell(*)");
    expect(allowed).not.toContain("Bash(*)");
  });

  test("it refuses to start without an API key", async () => {
    expect(() => ClaudeHeadless.requireApiKey({})).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => new ClaudeHeadless({}).run("x", { cwd: ".", maxTurns: 1 })).toThrow(/--claude-login/);
  });
});

describe("finding Claude Code when it is not on PATH (the editor chat)", () => {
  let home: string;
  beforeEach(() => (home = mkdtempSync(join(tmpdir(), "mvpb-claude-"))));
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const bin = (editor: string, ext: string, exe = "claude.exe") => {
    const p = join(home, editor, "extensions", `anthropic.claude-code-${ext}-win32-x64`, "resources", "native-binary", exe);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, "x");
    return p;
  };
  const mkEnv = () => ({ PATH: join(home, "empty"), PATHEXT: ".EXE;.CMD" });

  test("uses the copy bundled in the editor extension, the newest one", () => {
    bin(".vscode", "2.1.34");
    const newest = bin(".vscode", "2.1.339");
    expect(findClaudeBinary(mkEnv(), "win32", home)).toBe(newest);
  });

  test("prefers the program the running session names, then an explicit MVPB_CLAUDE_PATH", () => {
    bin(".vscode", "2.1.339");
    const exec = join(home, "session-claude.exe");
    writeFileSync(exec, "x");
    expect(findClaudeBinary({ ...mkEnv(), CLAUDE_CODE_EXECPATH: exec }, "win32", home)).toBe(exec);
    const mine = join(home, "mine.exe");
    writeFileSync(mine, "x");
    expect(findClaudeBinary({ ...mkEnv(), CLAUDE_CODE_EXECPATH: exec, MVPB_CLAUDE_PATH: mine }, "win32", home)).toBe(mine);
  });

  test("keeps plain claude when it is on PATH, and when nothing is found", () => {
    bin(".vscode", "2.1.339");
    const dir = join(home, "bin");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "claude.exe"), "x");
    expect(findClaudeBinary({ PATH: dir, PATHEXT: ".EXE" }, "win32", home)).toBe("claude");
    expect(findClaudeBinary(mkEnv(), "win32", join(home, "nowhere"))).toBe("claude");
  });

  test("works on Linux and macOS names too", () => {
    const p = bin(".vscode", "3.0.1", "claude");
    expect(findClaudeBinary({ PATH: "" }, "linux", home)).toBe(p);
  });

  test("a start failure says where it looked", async () => {
    const r = await new ClaudeHeadless({ PATH: "" }, "definitely-not-a-real-command-mvpb", undefined, true).run("x", { cwd: ".", maxTurns: 1 });
    expect(r.ok).toBe(false);
    expect(r.error?.kind === "failed" && r.error.message).toMatch(/MVPB_CLAUDE_PATH/);
  });
});


describe("what the agent may run, and saying what it was refused", () => {
  test("a PowerShell session's everyday commands are allowed, deleting is not", () => {
    for (const c of ["PowerShell(Select *)", "PowerShell(Set-Location *)", "PowerShell(Get-ChildItem *)", "PowerShell(Start-Process *)", "PowerShell(Invoke-WebRequest http://localhost*)", "Bash(cd *)"]) {
      expect(ALLOWED_TOOLS).toContain(c);
    }
    expect(ALLOWED_TOOLS.some((r) => /Remove-Item|\brm\b|Stop-Process|Invoke-WebRequest \*|curl \*/.test(r))).toBe(false);
    expect(DENIED_TOOLS).toContain("PowerShell(Remove-Item -Recurse *)");
  });
  test("the file tools have path rules, so PowerShell's write cmdlets are not refused", () => {
    expect(ALLOWED_TOOLS).toEqual(expect.arrayContaining(["Edit(**)", "Write(**)", "PowerShell(Add-Content *)", "PowerShell(Set-Content *)"]));
  });
  test("a refused command is named in the result", () => {
    const out = JSON.stringify({ result: "I could not finish.", is_error: false, subtype: "success", permission_denials: [{ tool_name: "PowerShell", tool_input: { command: "Stop-Process -Name node" } }] });
    const r = classifyClaudeOutput(out, "", 0);
    expect(r.text).toContain("I could not finish.");
    expect(r.text).toContain("PowerShell: Stop-Process -Name node");
  });
});

describe("the subscription's own limit message", () => {
  // 2026-12-10 12:00 UTC = 17:30 in Asia/Kolkata
  const now = Date.UTC(2026, 11, 10, 12, 0);
  const msg = "You've hit your 5-hour limit · resets 7:10pm (Asia/Kolkata)";
  test("reads the reset time in the zone it names", () => {
    expect(parseResetTime(msg, now)).toBe(Date.UTC(2026, 11, 10, 13, 40)); // 19:10 IST = 13:40 UTC
  });
  test("a time already passed today means tomorrow", () => {
    expect(parseResetTime("You've hit your 5-hour limit · resets 5:00pm (Asia/Kolkata)", now)).toBe(Date.UTC(2026, 11, 11, 11, 30));
  });
  test("a weekly limit with a date", () => {
    expect(parseResetTime("You've hit your weekly limit · resets Dec 12, 3am (UTC)", now)).toBe(Date.UTC(2026, 11, 12, 3, 0));
  });
  test("it is a usage limit to wait out, not a failure", () => {
    const e = classifyError(msg, "", now);
    expect(e).toMatchObject({ kind: "usage_limit", resetAt: Date.UTC(2026, 11, 10, 13, 40) });
    expect(classifyError("You've hit your weekly limit", "", now).kind).toBe("spend_cap"); // no time: retried every 30 minutes in login mode
  });
});

describe("the agent cannot read the owner's secrets", () => {
  test("env files, keys and credentials are denied to the Read tool and to the shell's printers, examples are not", () => {
    for (const r of ["Read(**/.env)", "Read(**/.env.production)", "Read(**/*.pem)", "Read(~/.ssh/**)", "Bash(cat *.env)", "PowerShell(Get-Content *.pem)"]) expect(DENIED_TOOLS).toContain(r);
    expect(DENIED_TOOLS).not.toContain("Read(**/.env.example)");
  });
  test("the command line stays short enough for cmd.exe, which a claude.cmd shim goes through", () => {
    const settings = "C:\\Users\\" + "u".repeat(60) + "\\AppData\\Local\\Temp\\mvpb-agent-abc123\\settings.json";
    const args = claudeArgs("p", 60, settings, "some-model:latest", true);
    expect(args.map((a) => `"${a}"`).join(" ").length).toBeLessThan(1_000); // cmd.exe stops at 8,191
  });
});
