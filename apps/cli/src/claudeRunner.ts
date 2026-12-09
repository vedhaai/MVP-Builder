/**
 * The real agent for autopilot: Claude Code in headless mode (`claude -p`), API-key auth by default
 * (decision of 2026-11-25 in docs/DECISIONS.md); `--claude-login` is an explicit opt-in to the user's own login. Facts from the Claude Code docs; the exact JSON
 * keys and error wording are unverified against a live run, so parsing is defensive and the
 * classification is a pure function with tests.
 */
import type { AgentError, AgentResult, AgentRunner } from "./autopilot.js";
import { claudeOllamaEnv, type LocalModel } from "./ollama.js";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { findOnPath, launch, resolveLaunch } from "./spawnSafe.js";

export const ALLOWED_TOOLS = [
  "Read", "Edit", "Write", "Glob", "Grep", "Task",
  "Bash(mvpb *)", "Bash(git *)", "Bash(pnpm *)", "Bash(npm *)", "Bash(npx *)", "Bash(node *)",
  "Bash(ls *)", "Bash(mkdir *)", "Bash(cat *)",
  // other stacks: language toolchains, package managers and containers
  "Bash(python *)", "Bash(python3 *)", "Bash(pip *)", "Bash(pytest *)", "Bash(uv *)", "Bash(dotnet *)", "Bash(go *)",
  "Bash(cargo *)", "Bash(mvn *)", "Bash(gradle *)", "Bash(./gradlew *)", "Bash(bundle *)", "Bash(rails *)",
  "Bash(composer *)", "Bash(php *)", "Bash(docker *)", "Bash(yarn *)", "Bash(bun *)",
];

/**
 * Commands the agent may never run, whatever the allow-list says (deny wins). Pushing is `mvpb push`;
 * changing git remotes, config or hooks, publishing packages, logging in to a registry and tearing
 * things down are the user's decisions, not the agent's.
 */
const DENIED = [
  "mvpb destroy", "git push", "git remote", "git config", "git clone", "git reset --hard", "git clean", "git credential",
  "npm publish", "pnpm publish", "yarn publish", "npm login", "npm adduser", "npm token", "npm config", "pnpm config",
  "rm -rf", "docker login", "docker push", "docker run --privileged", "docker run --pid=host", "docker run -v /*",
];
export const DENIED_TOOLS = DENIED.flatMap((c) => [`Bash(${c})`, `Bash(${c} *)`]);

/**
 * What the agent gets from our environment: an allow-list, so a secret we did not think of (a Stripe
 * key, DATABASE_URL, SSH_AUTH_SOCK, a registry token) never reaches it by accident. The agent's own API
 * key and the variables a shell, a compiler and a package manager need to run are passed. To pass one
 * more variable on purpose, name it in MVPB_AGENT_ENV_PASS (comma separated).
 */
const AGENT_ENV_ALLOWED = new RegExp(
  "^(" +
    [
      // the agent's own key and endpoint (the user chose these for this run)
      "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL", "OPENAI_API_KEY", "CODEX_API_KEY", "GEMINI_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY",
      "OLLAMA_HOST", "OLLAMA_API_KEY", "MVPB_CREW_.*",
      // a working shell and toolchain
      "PATH", "PATHEXT", "HOME", "USER", "USERNAME", "LOGNAME", "SHELL", "TERM", "TZ", "LANG", "LANGUAGE", "LC_.*", "TMPDIR", "TEMP", "TMP", "CI", "NO_COLOR", "FORCE_COLOR",
      "XDG_.*", "PNPM_HOME", "VOLTA_HOME", "NVM_.*", "FNM_.*", "JAVA_HOME", "GOPATH", "GOROOT", "CARGO_HOME", "RUSTUP_HOME", "DOTNET_ROOT", "VIRTUAL_ENV", "PYENV_ROOT",
      // network settings behind a corporate proxy
      "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE",
      // Windows
      "SystemRoot", "SystemDrive", "windir", "ComSpec", "OS", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles[(]x86[)]", "ProgramW6432",
      "CommonProgramFiles", "ALLUSERSPROFILE", "PUBLIC", "USERDOMAIN", "COMPUTERNAME", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE",
    ].join("|") +
    ")$",
  "i",
);

/**
 * Still never passed even when MVPB_AGENT_ENV_PASS names them: other logins, git and package-registry
 * tokens, cloud credentials and git auth configuration.
 */
const AGENT_BLOCKED_ENV =
  /^(ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|GITHUB_TOKEN|GH_TOKEN|GITLAB_.*TOKEN.*|BITBUCKET_.*|NPM_TOKEN|NODE_AUTH_TOKEN|AZURE_.*|ARM_.*|AWS_.*|GOOGLE_APPLICATION_CREDENTIALS|GIT_ASKPASS|GIT_CONFIG_.*|SSH_AUTH_SOCK|MVPB_.*TOKEN.*)$/i;

/**
 * Variables that would make Claude Code bill the API instead of using its own stored login. Dropped in
 * login mode (`mvpb run --claude-login`), because Claude Code prefers an API key over a login when both exist.
 */
const LOGIN_MODE_DROPPED_ENV = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_BASE_URL)$/i;

/**
 * The environment the agent gets: its API key, what it needs to run, and nothing that holds another login.
 * In login mode (opt-in, Claude Code only) the API key is withheld so the agent uses the user's own Claude
 * Code login, and the token that `claude setup-token` creates (CLAUDE_CODE_OAUTH_TOKEN) is passed through.
 */
export function agentEnv(env: NodeJS.ProcessEnv, opts: { claudeLogin?: boolean; withhold?: string[] } = {}): NodeJS.ProcessEnv {
  const extra = new Set((env["MVPB_AGENT_ENV_PASS"] ?? "").split(",").map((n) => n.trim().toUpperCase()).filter(Boolean));
  const withheld = new Set((opts.withhold ?? []).map((n) => n.toUpperCase()));
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (withheld.has(k.toUpperCase())) continue; // login mode for another agent: its API key must not win over its login
    if (opts.claudeLogin) {
      if (LOGIN_MODE_DROPPED_ENV.test(k)) continue;
      if (k.toUpperCase() === "CLAUDE_CODE_OAUTH_TOKEN") {
        out[k] = v;
        continue;
      }
    }
    if (AGENT_BLOCKED_ENV.test(k)) continue;
    if (AGENT_ENV_ALLOWED.test(k) || extra.has(k.toUpperCase())) out[k] = v;
  }
  return out;
}

export function claudeArgs(prompt: string, maxTurns: number, model?: string, viaStdin = false): string[] {
  return [
    ...(model ? ["--model", model] : []),
    ...(viaStdin ? ["-p"] : ["-p", prompt]),
    "--output-format", "json",
    "--max-turns", String(maxTurns),
    "--permission-mode", "dontAsk",
    "--permission-prompts", "none",
    "--allowedTools", ...ALLOWED_TOOLS,
    "--disallowedTools", ...DENIED_TOOLS,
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

/**
 * When a usage/token limit says it resets, as epoch ms; undefined when no time can be read.
 * Understands: "limit reached|1760000000" (epoch seconds), "regain access on 2026-12-01 at 00:00 UTC"
 * or any ISO timestamp, "resets in 2h 14m" / "try again in 45 minutes", and "resets at 3pm" (local time).
 */
export function parseResetTime(message: string, now: number): number | undefined {
  const future = (t: number) => (Number.isFinite(t) && t > now ? t : undefined);
  const epoch = /limit reached\s*\|\s*(\d{10,13})\b/i.exec(message);
  if (epoch) return future(epoch[1]!.length === 10 ? Number(epoch[1]) * 1000 : Number(epoch[1]));
  const iso = /(\d{4}-\d{2}-\d{2})[ T]+(?:at\s+)?(\d{2}:\d{2})(?::\d{2})?(?:\.\d+)?\s*(utc|gmt|z|[+-]\d{2}:?\d{2})?/i.exec(message);
  if (iso) {
    const zone = iso[3] ? (/^[+-]/.test(iso[3]) ? iso[3].replace(/^([+-]\d{2})(\d{2})$/, "$1:$2") : "Z") : "";
    const t = Date.parse(`${iso[1]}T${iso[2]}:00${zone}`);
    if (!Number.isNaN(t)) return future(t);
  }
  const dur = /(?:reset|resets|retry|try again|available|regain access)[^.\d]{0,30}\bin\s+(?:(\d+)\s*h(?:ours?|rs?)?)?[\s,and]*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?/i.exec(message);
  if (dur && (dur[1] || dur[2])) return future(now + (Number(dur[1] ?? 0) * 60 + Number(dur[2] ?? 0)) * 60_000);
  const at = /(?:reset|resets|available)[^.\d]{0,20}\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(message);
  if (at) {
    let h = Number(at[1]) % 12;
    if (at[3]!.toLowerCase() === "pm") h += 12;
    const d = new Date(now);
    d.setHours(h, Number(at[2] ?? 0), 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return undefined;
}

export function classifyError(message: string, subtype = "", now: number = Date.now()): AgentError {
  const m = message.toLowerCase();
  if (/invalid x-api-key|authentication|unauthorized|\b401\b|api key/.test(m) && !/rate/.test(m)) return { kind: "auth", message };
  const resetAt = parseResetTime(message, now);
  if (resetAt !== undefined && /limit|quota|credit|usage|regain access/.test(m) && !/retry-after/.test(m)) return { kind: "usage_limit", resetAt, message };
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

const CLAUDE_NOT_FOUND_HINT =
  "Autopilot looks for Claude Code on PATH, then in the editor extension that started this session. Install Claude Code (https://claude.com/claude-code) or set MVPB_CLAUDE_PATH to the claude program.";

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Compares two dotted versions, newest last (2.1.339 > 2.1.34). */
const byVersion = (a: string, b: string): number => {
  const n = (s: string) => (/(\d+(?:\.\d+)+)/.exec(s)?.[1] ?? "0").split(".").map(Number);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

/**
 * Finds the Claude Code program to drive, so autopilot works from the chat without a separate terminal
 * install or login. In order: MVPB_CLAUDE_PATH; `claude` on PATH; CLAUDE_CODE_EXECPATH (set for everything
 * a Claude Code session starts, such as the VS Code chat); the newest copy bundled in an editor extension
 * (VS Code, Insiders, Cursor). All of them read the same sign-in in ~/.claude, so the chat's login is used.
 * Falls back to plain "claude", which fails with a clear message if nothing was found.
 */
export function findClaudeBinary(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home: string = homedir()): string {
  const explicit = env["MVPB_CLAUDE_PATH"];
  if (explicit && isFile(explicit)) return explicit;
  const onPath =
    platform === "win32"
      ? findOnPath("claude", env)
      : (env["PATH"] ?? "").split(delimiter).filter(Boolean).map((d) => join(d, "claude")).find((c) => existsSync(c) && isFile(c));
  if (onPath) return "claude";
  const exec = env["CLAUDE_CODE_EXECPATH"];
  if (exec && isFile(exec)) return exec;
  const exe = platform === "win32" ? "claude.exe" : "claude";
  const found: string[] = [];
  for (const editor of [".vscode", ".vscode-insiders", ".cursor"]) {
    const dir = join(home, editor, "extensions");
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (!n.startsWith("anthropic.claude-code-")) continue;
      const bin = join(dir, n, "resources", "native-binary", exe);
      if (isFile(bin)) found.push(bin);
    }
  }
  found.sort(byVersion);
  return found.at(-1) ?? "claude";
}

export class ClaudeHeadless implements AgentRunner {
  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly command = "claude",
    /** A local Ollama model: no Anthropic key is needed and none is sent. */
    private readonly local?: LocalModel,
    /** Opt-in: use the user's own Claude Code login (subscription) instead of an API key. */
    private readonly claudeLogin = false,
  ) {}

  static requireApiKey(env: NodeJS.ProcessEnv = process.env): void {
    if (!env["ANTHROPIC_API_KEY"]) {
      throw new Error(
        "mvpb run needs ANTHROPIC_API_KEY (your own key from the Anthropic Console). By default autopilot does not use a Claude subscription login; to use your Claude Code login instead, run it with --claude-login. Set the variable and run it again.",
      );
    }
  }

  run(prompt: string, opts: { cwd: string; maxTurns: number }): Promise<AgentResult> {
    if (!this.local && !this.claudeLogin) ClaudeHeadless.requireApiKey(this.env);
    return new Promise((resolve) => {
      const command = this.command === "claude" ? findClaudeBinary(this.env) : this.command;
      const l = resolveLaunch(command, this.env);
      let child;
      try {
        child = launch(l, claudeArgs(prompt, opts.maxTurns, this.local?.model, l.batch), {
          cwd: opts.cwd,
          env: { ...agentEnv(this.env, { claudeLogin: this.claudeLogin && !this.local }), ...(this.local ? claudeOllamaEnv(this.local) : {}) },
          ...(l.batch ? { stdin: prompt } : {}),
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        resolve({ ok: false, text: message, error: { kind: "failed", message: `could not start ${command}: ${message}. ${CLAUDE_NOT_FOUND_HINT}` } });
        return;
      }
      let out = "";
      let err = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.stderr.on("data", (d: Buffer) => (err += d.toString()));
      child.on("error", (e) => resolve({ ok: false, text: e.message, error: { kind: "failed", message: `could not start ${command}: ${e.message}. ${CLAUDE_NOT_FOUND_HINT}` } }));
      child.on("close", (code) => resolve(classifyClaudeOutput(out, err, code ?? 1)));
    });
  }
}
