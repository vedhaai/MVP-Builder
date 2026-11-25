import { resolve } from "node:path";
import {
  assertCredentialFreeRemote,
  basicAuthHeader,
  gitAuthEnv,
  redact,
  runGit,
  type GitResult,
  type TokenStore,
} from "@mvpb/providers-core";

export type GitRunner = (
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv },
) => Promise<GitResult>;

const PROTECTED_BRANCHES = new Set(["main", "master"]);

/**
 * The only way code reaches the remote. Remotes hold no credentials; the token is injected
 * into this one git process through environment configuration, for GitHub hosts only.
 */
export async function pushBranch(opts: {
  repoDir: string;
  store: TokenStore;
  git?: GitRunner;
  /** Only the CLI's own scaffold step may push the default branch. */
  allowDefaultBranch?: boolean;
}): Promise<{ ok: boolean; output: string }> {
  const git = opts.git ?? runGit;
  const cwd = resolve(opts.repoDir);

  const inside = await git(["rev-parse", "--is-inside-work-tree"], { cwd });
  if (inside.code !== 0) throw new Error(`${cwd} is not a git repo. Run mvpb push inside a repo folder.`);

  const branchRes = await git(["rev-parse", "--abbrev-ref", "HEAD"], { cwd });
  const branch = branchRes.stdout.trim();
  if (!branch || branch === "HEAD") throw new Error("No branch checked out; nothing to push.");
  if (PROTECTED_BRANCHES.has(branch) && !opts.allowDefaultBranch) {
    throw new Error(`Refusing to push ${branch}. Agents work on story branches and open PRs; main is protected.`);
  }

  const remote = await git(["remote", "get-url", "origin"], { cwd });
  if (remote.code !== 0) throw new Error("No 'origin' remote. Setup creates it; run /mvpb:continue.");
  const url = remote.stdout.trim();
  assertCredentialFreeRemote(url);

  let env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  let token: string | undefined;
  if (/^https:\/\/github\.com\//i.test(url)) {
    token = await opts.store.get("github");
    if (!token) throw new Error("Not signed in to GitHub. Run: mvpb login github");
    env = gitAuthEnv({ baseUrl: "https://github.com/", header: basicAuthHeader("x-access-token", token) });
  }

  const res = await git(["push", "-u", "origin", branch], { cwd, env });
  const output = redact(`${res.stdout}${res.stderr}`.trim(), token ? [token] : []);
  return { ok: res.code === 0, output };
}
