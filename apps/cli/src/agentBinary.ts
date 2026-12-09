/**
 * Finding a coding agent's program when it is not on PATH, so autopilot works from an editor chat without a
 * separate terminal install or sign-in. Editors that host an agent ship their own copy of its program, and
 * that copy reads the same sign-in as the chat (Claude Code: ~/.claude, Codex: ~/.codex, Gemini: ~/.gemini).
 * The extension folder layouts are not a documented interface, so apart from Claude Code's (checked against
 * a real install) the extensions are searched for the program by name, a few folders deep.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { findOnPath } from "./spawnSafe.js";

export interface AgentBinarySpec {
  /** The program name without an extension: "claude", "codex", "gemini". */
  name: string;
  /** Environment variable that names the program on purpose, e.g. MVPB_CLAUDE_PATH. */
  override: string;
  /** Set by the agent itself for everything it starts (Claude Code: CLAUDE_CODE_EXECPATH). */
  sessionPathVar?: string;
  /** Extension folder name prefixes to look in, under <home>/<editor>/extensions. */
  extensionPrefixes: string[];
  /** Other folders where a global install usually lands (searched for the name, non-recursively). */
  extraDirs?(env: NodeJS.ProcessEnv, home: string): string[];
}

const EDITORS = [".vscode", ".vscode-insiders", ".cursor"];

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Compares two dotted versions, newest last (2.1.339 > 2.1.34). */
function byVersion(a: string, b: string): number {
  const n = (s: string) => (/(\d+(?:\.\d+)+)/.exec(s)?.[1] ?? "0").split(".").map(Number);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** The program's file name under a folder, searching a few levels down (never into node_modules). */
function searchFor(dir: string, files: Set<string>, depth: number): string | undefined {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const e of entries) if (e.isFile() && files.has(e.name.toLowerCase())) return join(dir, e.name);
  if (depth <= 0) return undefined;
  for (const e of entries) {
    if (!e.isDirectory() || e.name === "node_modules") continue;
    const hit = searchFor(join(dir, e.name), files, depth - 1);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * In order: the override variable; the program on PATH (returns the plain name, so it is started the usual
 * way); the program the running session names; common global install folders; the newest copy inside an
 * editor extension. Falls back to the plain name, which then fails with a clear message.
 */
export function findAgentBinary(
  spec: AgentBinarySpec,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const explicit = env[spec.override];
  if (explicit && isFile(explicit)) return explicit;
  const onPath =
    platform === "win32"
      ? findOnPath(spec.name, env)
      : (env["PATH"] ?? "").split(delimiter).filter(Boolean).map((d) => join(d, spec.name)).find((c) => existsSync(c) && isFile(c));
  if (onPath) return spec.name;
  const session = spec.sessionPathVar ? env[spec.sessionPathVar] : undefined;
  if (session && isFile(session)) return session;

  const names = new Set(platform === "win32" ? [`${spec.name}.exe`, `${spec.name}.cmd`] : [spec.name]);
  for (const dir of spec.extraDirs?.(env, home) ?? []) {
    const hit = searchFor(dir, names, 0);
    if (hit) return hit;
  }

  const found: { folder: string; file: string }[] = [];
  for (const editor of EDITORS) {
    const root = join(home, editor, "extensions");
    let dirs: string[] = [];
    try {
      dirs = readdirSync(root);
    } catch {
      continue;
    }
    for (const d of dirs) {
      if (!spec.extensionPrefixes.some((p) => d.startsWith(p))) continue;
      const hit = searchFor(join(root, d), names, 4);
      if (hit) found.push({ folder: d, file: hit });
    }
  }
  // newest extension version last; the version is in the extension folder name
  found.sort((a, b) => byVersion(a.folder, b.folder));
  return found.at(-1)?.file ?? spec.name;
}

const appData = (env: NodeJS.ProcessEnv, home: string) => env["APPDATA"] ?? join(home, "AppData", "Roaming");

export const CLAUDE_SPEC: AgentBinarySpec = {
  name: "claude",
  override: "MVPB_CLAUDE_PATH",
  sessionPathVar: "CLAUDE_CODE_EXECPATH",
  extensionPrefixes: ["anthropic.claude-code-"],
};

export const CODEX_SPEC: AgentBinarySpec = {
  name: "codex",
  override: "MVPB_CODEX_PATH",
  extensionPrefixes: ["openai.chatgpt-", "openai.codex"],
  extraDirs: (env, home) => [join(appData(env, home), "npm"), join(home, ".volta", "bin"), join(home, ".local", "bin")],
};

export const GEMINI_SPEC: AgentBinarySpec = {
  name: "gemini",
  override: "MVPB_GEMINI_PATH",
  extensionPrefixes: ["google.geminicodeassist-", "google.gemini"],
  extraDirs: (env, home) => [join(appData(env, home), "npm"), join(home, ".volta", "bin"), join(home, ".local", "bin")],
};

export const AGENT_SPECS: Record<string, AgentBinarySpec> = { claude: CLAUDE_SPEC, codex: CODEX_SPEC, gemini: GEMINI_SPEC };

/** What to tell the user when an agent's program could not be started. */
export function notFoundHint(spec: AgentBinarySpec, label: string): string {
  return `Autopilot looks for ${label} on PATH, then where the editor that started this session keeps it. Install ${label}, or set ${spec.override} to its program.`;
}
