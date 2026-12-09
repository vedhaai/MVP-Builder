import { existsSync } from "node:fs";
import { join } from "node:path";
import type { State } from "@mvpb/core";
import type { GitRunner } from "./push.js";

export interface ManualChange {
  role: string;
  dir: string;
  abs: string;
  branch: string;
  /** The story branch this repo should be on, when a story in flight targets it. */
  storyBranch?: string;
  files: string[];
  reason: string;
}

type Repos = Record<string, { owner: string; name: string; dir: string }>;

async function out(git: GitRunner, cwd: string, args: string[]): Promise<string> {
  const r = await git(args, { cwd });
  return r.code === 0 ? r.stdout.trim() : "";
}

/** Raw output: porcelain lines start with a space that trim() would eat. */
async function raw(git: GitRunner, cwd: string, args: string[]): Promise<string> {
  const r = await git(args, { cwd });
  return r.code === 0 ? r.stdout : "";
}

/** Folders test and build tools write that no one commits (a project that forgot to ignore them is not a manual change). */
export const TOOL_OUTPUT = ["test-results", "playwright-report", "coverage", ".nyc_output", "blob-report"].map((d) => `:(exclude,glob)**/${d}/**`);

const excludeSpec = (state: State, dir: string): string[] => {
  const spec = String(state.setup["openspecDir"] ?? "");
  return [...(spec.startsWith(`${dir}/`) ? [`:(exclude)${spec.slice(dir.length + 1)}`] : []), ...TOOL_OUTPUT];
};

/**
 * Changes nobody asked the CLI to make: edits on a repo no story is working in, or uncommitted
 * edits sitting on the wrong branch. Uncommitted work on the story's own branch is the agent
 * working, so it is not reported. The openspec folder is managed separately.
 */
export async function findManualChanges(root: string, git: GitRunner, state: State): Promise<ManualChange[]> {
  const repos = (state.setup["repos"] ?? {}) as Repos;
  const inFlight = Object.values(state.stories).filter((s) => (s.status === "in_progress" || s.status === "in_review") && s.branch);
  const found: ManualChange[] = [];
  for (const [role, r] of Object.entries(repos)) {
    const abs = join(root, r.dir);
    if (!existsSync(join(abs, ".git"))) continue;
    const files = (await raw(git, abs, ["status", "--porcelain", "--", ".", ...excludeSpec(state, r.dir)]))
      .split("\n")
      .filter(Boolean)
      .map((l) => l.slice(3));
    if (files.length === 0) continue;
    const branch = await out(git, abs, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const story = inFlight.find((s) => s.repos.includes(role));
    if (story && branch === story.branch) continue; // the agent's own work in progress
    found.push({
      role,
      dir: r.dir,
      abs,
      branch,
      ...(story?.branch ? { storyBranch: story.branch } : {}),
      files,
      reason: story
        ? `${r.dir} has uncommitted changes on ${branch}, not on the story branch ${story.branch}`
        : `${r.dir} has uncommitted changes that belong to no story`,
    });
  }
  return found;
}

export async function workspaceIssues(root: string, git: GitRunner, state: State): Promise<string[]> {
  const changes = await findManualChanges(root, git, state);
  return changes.map(
    (c) =>
      `${c.reason} (${c.files.slice(0, 5).join(", ")}${c.files.length > 5 ? ", ..." : ""}). Decide with: mvpb resolve keep | include | discard`,
  );
}

export type Resolution = "keep" | "include" | "discard";

/**
 * keep: stash the changes (nothing is lost, the tree is clean). include: commit them on the story
 * branch as part of the story. discard: throw them away; the caller must have asked the user.
 */
export async function resolveManualChanges(
  root: string,
  git: GitRunner,
  state: State,
  action: Resolution,
): Promise<string[]> {
  const changes = await findManualChanges(root, git, state);
  const log: string[] = [];
  const must = async (cwd: string, args: string[]) => {
    const r = await git(args, { cwd });
    if (r.code !== 0) throw new Error(`git ${args[0]} failed in ${cwd}: ${(r.stderr || r.stdout).trim()}`);
  };
  for (const c of changes) {
    const ex = excludeSpec(state, c.dir);
    if (action === "keep") {
      await must(c.abs, ["stash", "push", "-u", "-m", `mvpb: your manual changes (${new Date().toISOString()})`, "--", ".", ...ex]);
      log.push(`${c.dir}: your changes are saved in a git stash (git stash list); the tree is clean.`);
    } else if (action === "include") {
      if (!c.storyBranch) throw new Error(`${c.dir} is not part of a story in progress, so there is nothing to include them in. Use keep or discard.`);
      await must(c.abs, ["checkout", c.storyBranch]);
      await must(c.abs, ["add", "-A", "--", ".", ...ex]);
      const email = await out(git, c.abs, ["config", "user.email"]);
      await must(c.abs, [...(email ? [] : ["-c", "user.name=MVP Builder user", "-c", "user.email=noreply@users.noreply.github.com"]), "commit", "-m", "chore: include manual changes in the story"]);
      log.push(`${c.dir}: your changes are committed on ${c.storyBranch}.`);
    } else {
      await must(c.abs, ["restore", "--staged", "--worktree", "--", ".", ...ex]);
      await must(c.abs, ["clean", "-fd", "--", ".", ...ex]);
      log.push(`${c.dir}: your changes were discarded.`);
    }
  }
  if (changes.length === 0) log.push("There are no manual changes to resolve.");
  return log;
}
