import { resolve } from "node:path";
import { describeFindings, scanOutgoing } from "./secretScan.js";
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

/**
 * Environment for one git process talking to `url`. The token is injected for GitHub hosts
 * only; any other remote gets no credentials at all.
 */
export async function authEnvForRemote(
  url: string,
  store: TokenStore,
): Promise<{ env: NodeJS.ProcessEnv; token?: string }> {
  if (/^https:\/\/github\.com\//i.test(url)) {
    const token = await store.get("github");
    if (!token) throw new Error("Not signed in to GitHub. Run: mvpb login github");
    return {
      env: gitAuthEnv({ baseUrl: "https://github.com/", header: basicAuthHeader("x-access-token", token) }),
      token,
    };
  }
  return { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } };
}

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
  /** After a rebase of the story branch (never the default branch). */
  forceWithLease?: boolean;
  /** Set false only in tests: the scan for secrets is the safety net that keeps a key from reaching the remote. */
  scanSecrets?: boolean;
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

  if (opts.scanSecrets !== false) {
    let found;
    try {
      found = await scanOutgoing(git, cwd, branch);
    } catch (e) {
      return { ok: false, output: `Not pushed: the check for secrets could not run (${e instanceof Error ? e.message : String(e)}).` };
    }
    if (found.length > 0) return { ok: false, output: describeFindings(found) };
  }

  const { env, token } = await authEnvForRemote(url, opts.store);

  const res = await git(["push", ...(opts.forceWithLease ? ["--force-with-lease"] : []), "-u", "origin", branch], { cwd, env });
  const output = redact(`${res.stdout}${res.stderr}`.trim(), token ? [token] : []);
  return { ok: res.code === 0, output };
}
