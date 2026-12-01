import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ActionLog, actionKey, type RepoRole } from "@mvpb/core";
import { bootstrapRepos, type Layout, type Tech } from "@mvpb/templates";
import type { ProtectResult, Provider, TokenStore } from "@mvpb/providers-core";
import { pushBranch, type GitRunner } from "./push.js";

export type CiMode = "actions" | "mvpb-checks";

/** The status context branch protection requires, for each way CI can run. */
export const requiredCheckContext = (mode: CiMode): string => (mode === "actions" ? "checks" : "mvpb/checks");

/** Does this checkout carry a CI workflow? Only then is there a check to wait for. */
export function hasCiWorkflow(repoDir: string): boolean {
  const dir = join(repoDir, ".github", "workflows");
  return existsSync(dir) && readdirSync(dir).some((f) => /\.ya?ml$/.test(f));
}

export interface ScaffoldInput {
  root: string;
  buildId: string;
  provider: Provider;
  store: TokenStore;
  git: GitRunner;
  tech: Tech;
  layout: Layout;
  name: string;
  title: string;
  owner: string;
  ciMode: CiMode;
  /** role -> repo folder name (relative to the workspace root) */
  repos: Partial<Record<RepoRole, { name: string; dir: string }>>;
}

async function commitAll(git: GitRunner, cwd: string, login: string, message: string): Promise<void> {
  const must = async (args: string[]) => {
    const r = await git(args, { cwd });
    if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim() || r.stdout.trim()}`);
    return r;
  };
  // the first commit on an empty clone lands on main whatever the local default branch is
  await must(["symbolic-ref", "HEAD", "refs/heads/main"]);
  await must(["add", "-A"]);
  const email = await git(["config", "user.email"], { cwd });
  const identity = email.stdout.trim()
    ? []
    : ["-c", `user.name=${login}`, "-c", `user.email=${login}@users.noreply.github.com`];
  await must([...identity, "commit", "-m", message]);
}

/**
 * Write the neutral bootstrap (README, .gitignore) into each repo, make the first commit, push main (the one time the CLI
 * itself pushes the default branch), then protect it. Idempotent per repo.
 * Returns the protection outcome per role so the caller can tell the user honestly.
 */
export async function scaffoldRepos(i: ScaffoldInput): Promise<Partial<Record<RepoRole, ProtectResult>>> {
  const rendered = bootstrapRepos({ tech: i.tech, layout: i.layout, name: i.name, title: i.title, owner: i.owner });
  const log = new ActionLog(i.root);
  const login = (await i.provider.currentUser()).login;
  const out: Partial<Record<RepoRole, ProtectResult>> = {};

  for (const [role, repo] of Object.entries(i.repos) as [RepoRole, { name: string; dir: string }][]) {
    const files = rendered[role] ?? [];
    const result = await log.once(actionKey(i.buildId, "setup", `scaffold-${role}`), async () => {
      const dir = join(i.root, repo.dir);
      for (const f of files) {
        const p = join(dir, f.path);
        // never overwrite what is already there (the openspec files moved in from the drafts)
        if (existsSync(p)) continue;
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, f.content);
      }
      await commitAll(i.git, dir, login, `chore: bootstrap repository (${i.tech.frontend}, ${i.tech.backend}, ${i.tech.database})`);
      const pushed = await pushBranch({ repoDir: dir, store: i.store, git: i.git, allowDefaultBranch: true });
      if (!pushed.ok) throw new Error(`Could not push the first commit of ${repo.name}: ${pushed.output}`);
      // A new repo has no CI workflow yet (the first story writes it), so requiring a check now would
      // block the design PR for ever. Protection starts with pull requests only; the check is required
      // from the moment a story merges the workflow (see armRequiredCheck).
      const protection = await i.provider.protectMain({ owner: i.owner, name: repo.name }, { requiredChecks: [] });
      return JSON.stringify(protection);
    });
    out[role] = JSON.parse(result) as ProtectResult;
  }
  return out;
}
