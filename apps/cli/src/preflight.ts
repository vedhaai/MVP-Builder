import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Provider, TokenStore } from "@mvpb/providers-core";

export interface PreflightDeps {
  store: TokenStore;
  providerFor: (token: string) => Provider;
  /** Runs the GitHub sign-in (device code) and resolves when it finished. */
  signIn: () => Promise<boolean>;
  out: (line: string) => void;
  hasGit?: () => boolean;
  /** Claude Code in sign-in mode: is there a stored sign-in? */
  claudeSignedIn?: () => boolean;
  /** Which agent and mode this run uses, to check its sign-in. */
  agent: string;
  login: boolean;
}

const gitInstalled = (): boolean => spawnSync("git", ["--version"], { stdio: "ignore" }).status === 0;

export const claudeSignInFound = (env: NodeJS.ProcessEnv = process.env, home: string = homedir()): boolean =>
  Boolean(env["CLAUDE_CODE_OAUTH_TOKEN"]) || existsSync(join(home, ".claude", ".credentials.json")) || existsSync(join(home, ".claude.json"));

/**
 * Everything autopilot needs from you, checked once at the start so the run never stops halfway for a
 * permission: git, the GitHub sign-in (asked now if missing) and the agent's sign-in.
 * Returns the problems that make a run pointless; warnings are printed and do not stop it.
 */
export async function preflight(d: PreflightDeps): Promise<string[]> {
  const problems: string[] = [];
  d.out("Checking what the run needs before it starts...");

  if (!(d.hasGit ?? gitInstalled)()) problems.push("git is not installed or not on PATH. Install it from https://git-scm.com and run again.");
  else d.out("  git: found");

  let token = await d.store.get("github");
  let valid = false;
  if (token) {
    try {
      const u = await d.providerFor(token).currentUser();
      valid = true;
      d.out(`  GitHub: signed in as ${u.login}`);
    } catch (e) {
      const msg = (e as Error).message;
      if (/401|403|bad credentials|unauthor|expired|revoked|rejected the token|mvpb login github/i.test(msg)) token = undefined;
      else {
        valid = true; // cannot tell (network?): do not force a new sign-in over a hiccup
        d.out(`  GitHub: could not check the saved sign-in (${msg.split("\n")[0]}); continuing`);
      }
    }
  }
  if (!token || !valid) {
    d.out("  GitHub: not signed in. Sign in now (one time); the token goes to the OS keychain, never to the agent.");
    const ok = await d.signIn().catch((e: Error) => {
      d.out(e.message);
      return false;
    });
    if (!ok || !(await d.store.get("github"))) problems.push("GitHub sign-in did not finish. Run `mvpb login github`, then run again.");
  }

  if (d.login && d.agent === "claude") {
    if (claudeSignInFound(process.env, undefined)) d.out("  Claude Code: sign-in found");
    else d.out("  Claude Code: no stored sign-in found here. If the run says it is not signed in, run `claude` once and log in.");
  }
  if (!problems.length) d.out("Ready. From here the only things you do are approve the plan and approve the design.");
  return problems;
}
