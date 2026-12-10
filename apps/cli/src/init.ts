import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { MVPB_DIR, newState, saveState, stateExists } from "@mvpb/core";
import { agentSpec, type AgentId } from "./agents.js";
import { CURSOR_READ_DENY, READ_DENY, SHELL_READ_DENY } from "./secretFiles.js";
import { claudeOllamaEnv, continueOllamaModel, type LocalModel } from "./ollama.js";

export interface InitResult {
  root: string;
  created: boolean;
  files: string[];
  /** The agent the command files were written for. */
  agent: string;
  openHint: string;
}

/**
 * Only two things need the user: approving the plan and approving the design (`mvpb approve` needs a real
 * terminal, so an agent cannot do it). Everything else the workflow does must run without a prompt, so each
 * agent is set to accept file edits and to run the workflow's commands: mvpb, git bookkeeping and the usual
 * build/test tools. Pushing is `mvpb push` (the agent never runs `git push`), and teardown, force pushes and
 * recursive deletes stay blocked.
 */
const MVPB = "mvpb";
const GIT = ["git add", "git commit", "git switch", "git checkout -b", "git status", "git diff", "git log", "git branch"];
const TOOLS = ["pnpm", "npm", "yarn", "npx", "node", "tsc", "vitest", "eslint", "pytest", "python -m pytest", "pip install", "mkdir"];
const RUN = [MVPB, ...GIT, ...TOOLS];
const BLOCKED = ["mvpb destroy", "git push", "git reset --hard", "rm -rf"];

export const CLAUDE_ALLOW = RUN.flatMap((c) => [`Bash(${c})`, `Bash(${c} *)`]);
export const CLAUDE_DENY = [...BLOCKED.flatMap((c) => [`Bash(${c})`, `Bash(${c} *)`]), ...READ_DENY, ...SHELL_READ_DENY];

type Json = Record<string, unknown>;
const union = (a: unknown, b: string[]): string[] => [...new Set([...(Array.isArray(a) ? (a as string[]) : []), ...b])];
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});

/**
 * Per-agent permission files, merged into whatever is already there. Each tool names its settings
 * differently; locations and keys are from each tool's docs and unverified against a live run (docs/DECISIONS.md).
 * Codex and Continue keep approvals in user-level config, and CrewAI runs headless, so they get a hint instead.
 */
const PERMISSION_FILES: Partial<Record<AgentId, { path: string; merge(s: Json): Json }[]>> = {
  claude: [
    {
      path: ".claude/settings.json",
      merge: (s) => {
        const p = obj(s["permissions"]);
        return { ...s, permissions: { ...p, defaultMode: p["defaultMode"] ?? "acceptEdits", allow: union(p["allow"], CLAUDE_ALLOW), deny: union(p["deny"], CLAUDE_DENY) } };
      },
    },
  ],
  gemini: [
    {
      path: ".gemini/settings.json",
      merge: (s) => ({
        ...s,
        general: { ...obj(s["general"]), defaultApprovalMode: obj(s["general"])["defaultApprovalMode"] ?? "auto_edit" },
        tools: {
          ...obj(s["tools"]),
          allowed: union(obj(s["tools"])["allowed"], RUN.map((c) => `run_shell_command(${c})`)),
          exclude: union(obj(s["tools"])["exclude"], BLOCKED.map((c) => `run_shell_command(${c})`)),
        },
      }),
    },
  ],
  cursor: [
    {
      path: ".cursor/cli.json",
      merge: (s) => ({
        ...s,
        permissions: {
          ...obj(s["permissions"]),
          allow: union(obj(s["permissions"])["allow"], ["Read(**)", "Write(**)", ...RUN.map((c) => `Shell(${c})`)]),
          deny: union(obj(s["permissions"])["deny"], [...BLOCKED.map((c) => `Shell(${c})`), ...CURSOR_READ_DENY]),
        },
      }),
    },
  ],
  copilot: [
    {
      path: ".vscode/settings.json",
      merge: (s) => ({
        ...s,
        "chat.tools.edits.autoApprove": { ...obj(s["chat.tools.edits.autoApprove"]), "**": true },
        "chat.tools.terminal.autoApprove": {
          ...obj(s["chat.tools.terminal.autoApprove"]),
          ...Object.fromEntries(RUN.map((c) => [c, true])),
          ...Object.fromEntries(BLOCKED.map((c) => [c, false])),
        },
      }),
    },
  ],
};

/** Merge the allowlist of each chosen agent into its settings file; a file that is not valid JSON is left alone. */
function writePermissions(root: string, id: AgentId | "all"): void {
  const ids = id === "all" ? (Object.keys(PERMISSION_FILES) as AgentId[]) : [id];
  for (const agent of ids) {
    for (const { path, merge } of PERMISSION_FILES[agent] ?? []) {
      const target = join(root, path);
      let settings: Json = {};
      if (existsSync(target)) {
        try {
          settings = JSON.parse(readFileSync(target, "utf8")) as Json;
        } catch {
          continue;
        }
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, JSON.stringify(merge(settings), null, 2) + "\n");
    }
  }
}

/**
 * Create a workspace root (empty folder) and write the tool command files.
 * Re-running in an existing workspace only regenerates the command files.
 */
export function initWorkspace(dir: string, agent = "claude", local?: LocalModel): InitResult {
  const spec = agentSpec(agent);
  const root = resolve(dir);
  mkdirSync(root, { recursive: true });

  const existing = stateExists(root);
  if (!existing && readdirSync(root).length > 0) {
    const hasRepo = readdirSync(root, { withFileTypes: true }).some((e) => e.isDirectory() && existsSync(join(root, e.name, ".git")));
    throw new Error(
      hasRepo
        ? `${root} has repos but no .mvpb/ record. If this is an MVP Builder workspace, recover it with: mvpb verify --rebuild`
        : `${root} is not empty. Open an empty folder: every repo is cloned into its own subfolder of the workspace.`,
    );
  }
  if (!existing) {
    mkdirSync(join(root, MVPB_DIR), { recursive: true });
    saveState(root, newState(`b-${randomBytes(4).toString("hex")}`));
  }

  const files = spec.render();
  for (const f of files) {
    const target = join(root, f.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, f.content);
  }
  writePermissions(root, spec.id);
  if (local && (spec.id === "claude" || spec.id === "all")) {
    // Claude Code reads env from .claude/settings.local.json (personal, not committed); keep any settings already there.
    const target = join(root, ".claude", "settings.local.json");
    let settings: Record<string, unknown> = {};
    if (existsSync(target)) {
      try {
        settings = JSON.parse(readFileSync(target, "utf8")) as Record<string, unknown>;
      } catch {
        throw new Error(`${target} is not valid JSON; fix or remove it and run init again.`);
      }
    }
    const env = { ...(settings["env"] as Record<string, string> | undefined), ...claudeOllamaEnv(local), ANTHROPIC_MODEL: local.model };
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify({ ...settings, env }, null, 2) + "\n");
  }
  if (local && (spec.id === "continue" || spec.id === "all")) {
    const target = join(root, ".continue", "models", "mvpb-ollama.yaml");
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, continueOllamaModel(local));
  }
  return { root, created: !existing, files: files.map((f) => f.path), agent: spec.id, openHint: spec.openHint };
}

export const workspaceReady = (root: string) => existsSync(join(root, MVPB_DIR, "state.json"));
