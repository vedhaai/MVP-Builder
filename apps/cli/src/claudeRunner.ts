/**
 * The real agent for autopilot: Claude Code in headless mode (`claude -p`), API-key auth by default
 * (decision of 2026-11-25 in docs/DECISIONS.md); `--claude-login` is an explicit opt-in to the user's own login. Facts from the Claude Code docs; the exact JSON
 * keys and error wording are unverified against a live run, so parsing is defensive and the
 * classification is a pure function with tests.
 */
import { pushBlockEnv } from "@mvpb/providers-core";
import type { AgentError, AgentResult, AgentRunner } from "./autopilot.js";
import { claudeOllamaEnv, type LocalModel } from "./ollama.js";
import { CLAUDE_SPEC, findAgentBinary, notFoundHint } from "./agentBinary.js";
import { launch, resolveLaunch } from "./spawnSafe.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { READ_DENY, SHELL_READ_DENY } from "./secretFiles.js";

/**
 * On Windows Claude Code runs shell commands with its PowerShell tool, not Bash, and unattended ("dontAsk")
 * it denies whatever is not allowed. Allowing only Bash(...) meant `mvpb done` was refused, so no step ever
 * finished and the same step ran again and again. Every Bash rule therefore has a PowerShell twin.
 * (Checked against a real headless run: `PowerShell(mvpb *)` allows, and a PowerShell deny wins over it.)
 */
const withPowerShell = (rules: string[]): string[] => [...rules, ...rules.filter((r) => r.startsWith("Bash(")).map((r) => `PowerShell(${r.slice(5)}`)];

/**
 * The everyday commands of a PowerShell session (and their shell twins): moving around, reading and writing
 * files, waiting, starting a dev server and asking localhost whether it is up. Deleting (Remove-Item, rm) is
 * not here on purpose, and the network is only localhost.
 */
const SHELL_BASICS = [
  "Bash(cd *)", "Bash(pwd)", "Bash(echo *)", "Bash(sleep *)", "Bash(cp *)", "Bash(mv *)", "Bash(touch *)", "Bash(head *)", "Bash(tail *)",
  "Bash(grep *)", "Bash(find *)", "Bash(sort *)", "Bash(wc *)", "Bash(curl http://localhost*)", "Bash(curl http://127.0.0.1*)",
];
const POWERSHELL_BASICS = [
  "Set-Location", "Get-Location", "Push-Location", "Pop-Location", "cd", "pwd", "Get-ChildItem", "ls", "dir", "Get-Item", "Get-Content", "cat", "type",
  "Set-Content", "Add-Content", "Out-File", "Test-Path", "New-Item", "Copy-Item", "Move-Item", "Select-String", "Write-Output", "Write-Host", "echo",
  "Start-Sleep", "sleep", "Start-Process", "Get-Process", "Join-Path", "Resolve-Path", "Split-Path", "Measure-Object", "Sort-Object", "Where-Object",
  "ForEach-Object", "Select-Object", "Get-Date", "ConvertTo-Json", "ConvertFrom-Json",
  // the short names people and agents type in pipelines
  "Select", "where", "foreach", "sort", "measure", "gci", "gc", "sl", "ni", "cpi", "cp", "mv", "mi", "sls", "ft", "fl", "Format-Table", "Format-List", "Out-String", "Out-Null",
  "Get-Command", "Get-Help", "Write-Error", "Get-Variable", "Set-Variable", "Get-Alias", "Get-FileHash", "Get-ItemProperty",
  "Invoke-WebRequest http://localhost*", "Invoke-WebRequest http://127.0.0.1*", "Invoke-RestMethod http://localhost*", "Invoke-RestMethod http://127.0.0.1*",
  "curl.exe http://localhost*", "curl.exe http://127.0.0.1*",
].map((c) => (c.includes("*") ? `PowerShell(${c})` : `PowerShell(${c} *)`));

/**
 * Path rules for the file tools. Without them Claude Code's PowerShell tool refuses the cmdlets that write a
 * file (Add-Content, Set-Content, Out-File, New-Item) even though they are in the list above, because it checks
 * a write against the Edit/Write path rules. (Checked against a real headless run: with these two rules the
 * four cmdlets run, and Remove-Item is still refused.) The bare "Edit" and "Write" below already allowed every
 * path, so this opens nothing new.
 */
const FILE_WRITE_PATHS = ["Edit(**)", "Write(**)"];

export const ALLOWED_TOOLS = [...SHELL_BASICS, ...POWERSHELL_BASICS, ...FILE_WRITE_PATHS, ...withPowerShell([
  "Read", "Edit", "Write", "Glob", "Grep", "Task", "Agent",
  "Bash(mvpb *)", "Bash(git *)", "Bash(pnpm *)", "Bash(npm *)", "Bash(npx *)", "Bash(node *)",
  "Bash(ls *)", "Bash(mkdir *)", "Bash(cat *)",
  // other stacks: language toolchains, package managers and containers
  "Bash(python *)", "Bash(python3 *)", "Bash(pip *)", "Bash(pytest *)", "Bash(uv *)", "Bash(dotnet *)", "Bash(go *)",
  "Bash(cargo *)", "Bash(mvn *)", "Bash(gradle *)", "Bash(./gradlew *)", "Bash(bundle *)", "Bash(rails *)",
  "Bash(composer *)", "Bash(php *)", "Bash(docker *)", "Bash(yarn *)", "Bash(bun *)",
])];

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
// PowerShell's own spellings of a recursive delete are denied as well as the Bash one
const DENIED_POWERSHELL_ONLY = ["Remove-Item -Recurse", "rm -r", "ri -r", "del -Recurse", "rd /s", "rmdir /s"];
// A remote with its own push address is not covered by the push block (pushBlockEnv), however git is called.
const DENIED_ANYWHERE = ["git * remote set-url*", "git *pushurl*"];
export const DENIED_TOOLS = [
  ...READ_DENY,
  ...DENIED_ANYWHERE.flatMap((c) => [`Bash(${c})`, `PowerShell(${c})`]),
  ...SHELL_READ_DENY,
  ...DENIED.flatMap((c) => [`Bash(${c})`, `Bash(${c} *)`]),
  ...[...DENIED, ...DENIED_POWERSHELL_ONLY].flatMap((c) => [`PowerShell(${c})`, `PowerShell(${c} *)`]),
];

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

/**
 * The permission rules as a settings file for `--settings`. They are not passed as --allowedTools and
 * --disallowedTools: together they are longer than the 8,191 characters cmd.exe allows, so a `claude.cmd`
 * shim on Windows could not be started at all.
 */
export function claudeSettings(): { permissions: { allow: string[]; deny: string[] } } {
  return { permissions: { allow: ALLOWED_TOOLS, deny: DENIED_TOOLS } };
}

export function claudeArgs(prompt: string, maxTurns: number, settingsFile: string, model?: string, viaStdin = false): string[] {
  return [
    ...(model ? ["--model", model] : []),
    ...(viaStdin ? ["-p"] : ["-p", prompt]),
    "--output-format", "json",
    "--max-turns", String(maxTurns),
    "--permission-mode", "dontAsk",
    "--permission-prompts", "none",
    "--settings", settingsFile,
  ];
}

/** Which commands Claude Code refused (outside the allow-list): said in the result, so a stuck step names its cause. */
export function deniedNote(json: Record<string, unknown> | undefined): string {
  const list = Array.isArray(json?.["permission_denials"]) ? (json["permission_denials"] as Record<string, unknown>[]) : [];
  const seen = new Set<string>();
  for (const d of list) {
    const input = (d["tool_input"] ?? {}) as Record<string, unknown>;
    const what = String(input["command"] ?? input["file_path"] ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    seen.add(`${String(d["tool_name"] ?? "tool")}: ${what}`);
  }
  return seen.size ? `
[Autopilot refused ${seen.size} command(s) as outside its allow-list: ${[...seen].slice(0, 5).join(" | ")}]` : "";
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
  const text = ((typeof json?.["result"] === "string" ? (json["result"] as string) : "") || errors || stdout.trim() || stderr.trim()) + deniedNote(json);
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
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The part of an instant as seen in a time zone (the machine's own when none is given or the name is unknown). */
function zoneParts(t: number, zone?: string): { y: number; m: number; d: number; h: number; mi: number } {
  let f: Intl.DateTimeFormat;
  try {
    f = new Intl.DateTimeFormat("en-US", { ...(zone ? { timeZone: zone } : {}), hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  } catch {
    f = new Intl.DateTimeFormat("en-US", { hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  }
  const g = Object.fromEntries(f.formatToParts(new Date(t)).map((p) => [p.type, Number(p.value)]));
  return { y: g["year"]!, m: g["month"]!, d: g["day"]!, h: g["hour"]!, mi: g["minute"]! };
}

/** The next instant at which the wall clock in `zone` reads h:mi (on the given day when a month and day are named). */
function wallClockToEpoch(now: number, h: number, mi: number, zone?: string, month?: string, day?: number): number {
  const at = (y: number, m: number, d: number): number => {
    const guess = Date.UTC(y, m - 1, d, h, mi);
    const seen = zoneParts(guess, zone); // what the zone reads at that instant: the difference is its offset
    return guess - (Date.UTC(seen.y, seen.m - 1, seen.d, seen.h, seen.mi) - guess);
  };
  const today = zoneParts(now, zone);
  const mIdx = month ? MONTHS.indexOf(month.slice(0, 3).toLowerCase()) : -1;
  if (mIdx >= 0 && day) {
    const t = at(today.y, mIdx + 1, day);
    return t > now ? t : at(today.y + 1, mIdx + 1, day);
  }
  const t = at(today.y, today.m, today.d);
  return t > now ? t : at(today.y, today.m, today.d + 1);
}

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
  // "resets 7:10pm (Asia/Kolkata)", "resets at 3pm", "resets Dec 12, 3am (UTC)"
  const at = /(?:reset|resets|available)[^.\d]{0,20}?(?:(?:on\s+)?([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+)?(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b(?:\s*\(([^)]+)\))?/i.exec(message);
  if (at) {
    let h = Number(at[3]) % 12;
    if (at[5]!.toLowerCase() === "pm") h += 12;
    return future(wallClockToEpoch(now, h, Number(at[4] ?? 0), at[6]?.trim(), at[1], at[2] ? Number(at[2]) : undefined));
  }
  return undefined;
}

export function classifyError(message: string, subtype = "", now: number = Date.now()): AgentError {
  const m = message.toLowerCase();
  if (/invalid x-api-key|authentication|unauthorized|\b401\b|api key/.test(m) && !/rate/.test(m)) return { kind: "auth", message };
  const resetAt = parseResetTime(message, now);
  if (resetAt !== undefined && /limit|quota|credit|usage|regain access/.test(m) && !/retry-after/.test(m)) return { kind: "usage_limit", resetAt, message };
  if (/spend limit|usage limit|credit balance|billing|quota|budget|hit your .{0,30}limit|\d+-hour limit|weekly limit|session limit|limit reached/.test(m) && !/retry-after/.test(m)) return { kind: "spend_cap", message };
  if (/\b429\b|rate.?limit|too many requests/.test(m)) {
    const after = /retry-after[^0-9]{0,6}(\d+)/.exec(m) ?? /retry (?:in|after) (\d+) ?s/.exec(m);
    // a 429 that names no wait is a limit we cannot wait out reliably: treat it as the spend cap
    return after ? { kind: "rate_limit", retryAfterMs: Number(after[1]) * 1000 } : { kind: "spend_cap", message };
  }
  if (/\b529\b|overloaded|\b5\d\d\b|server error|internal server|bad gateway|unavailable|timed? out|econnreset/.test(m)) return { kind: "overloaded", message };
  if (subtype === "error_max_turns") return { kind: "failed", message: `ran out of turns. ${message}` };
  return { kind: "failed", message };
}

const CLAUDE_NOT_FOUND_HINT = notFoundHint(CLAUDE_SPEC, "Claude Code");

/**
 * Finds the Claude Code program to drive, so autopilot works from the chat without a separate terminal
 * install or login (see agentBinary.ts). Falls back to plain "claude".
 */
export function findClaudeBinary(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home?: string): string {
  return findAgentBinary(CLAUDE_SPEC, env, platform, home);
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
      // outside the workspace, so the agent's file tools are not pointed at its own rules
      let settingsDir: string | undefined;
      const cleanUp = () => {
        if (settingsDir) rmSync(settingsDir, { recursive: true, force: true });
      };
      try {
        settingsDir = mkdtempSync(join(tmpdir(), "mvpb-agent-"));
        const settingsFile = join(settingsDir, "settings.json");
        writeFileSync(settingsFile, JSON.stringify(claudeSettings()));
        child = launch(l, claudeArgs(prompt, opts.maxTurns, settingsFile, this.local?.model, l.batch), {
          cwd: opts.cwd,
          env: { ...agentEnv(this.env, { claudeLogin: this.claudeLogin && !this.local }), ...pushBlockEnv(), ...(this.local ? claudeOllamaEnv(this.local) : {}) },
          ...(l.batch ? { stdin: prompt } : {}),
        });
      } catch (e) {
        cleanUp();
        const message = e instanceof Error ? e.message : String(e);
        resolve({ ok: false, text: message, error: { kind: "failed", message: `could not start ${command}: ${message}. ${CLAUDE_NOT_FOUND_HINT}` } });
        return;
      }
      let out = "";
      let err = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.stderr.on("data", (d: Buffer) => (err += d.toString()));
      child.on("error", (e) => (cleanUp(), resolve({ ok: false, text: e.message, error: { kind: "failed", message: `could not start ${command}: ${e.message}. ${CLAUDE_NOT_FOUND_HINT}` } })));
      child.on("close", (code) => (cleanUp(), resolve(classifyClaudeOutput(out, err, code ?? 1))));
    });
  }
}
