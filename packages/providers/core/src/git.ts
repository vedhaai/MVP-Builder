import { spawn } from "node:child_process";

/** Header git sends for HTTPS basic auth. The token lives only in this process's environment. */
export function basicAuthHeader(username: string, token: string): string {
  return `AUTHORIZATION: basic ${Buffer.from(`${username}:${token}`).toString("base64")}`;
}

/**
 * Environment for ONE git process that injects an auth header for one host.
 * - never a command-line argument (visible in the process list), never in a URL;
 * - credential helpers are reset and prompts are off, so nothing is written to
 *   .git/config or any helper's store;
 * - hooks and the file-system monitor are off: they are programs named by the repository, which the agent
 *   writes to, and they would inherit the header with the rest of the environment.
 */
export function gitAuthEnv(opts: {
  /** e.g. https://github.com/ */
  baseUrl: string;
  header: string;
  base?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(opts.base ?? process.env) };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_CONFIG_")) delete env[k];
  const entries: [string, string][] = [
    [`http.${opts.baseUrl}.extraheader`, opts.header],
    ["credential.helper", ""],
    ["core.hooksPath", "/dev/null"], // git on Windows understands this path too
    ["core.fsmonitor", "false"],
    // held here too, above whatever the repository says, in case it changes after it was checked
    ["protocol.ext.allow", "never"],
    ["core.askPass", ""],
    [`http.${opts.baseUrl}.sslVerify`, "true"],
    ["fetch.recurseSubmodules", "false"],
  ];
  env["GIT_CONFIG_COUNT"] = String(entries.length);
  entries.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  env["GIT_TERMINAL_PROMPT"] = "0";
  env["GCM_INTERACTIVE"] = "never";
  return env;
}

/**
 * Git configuration for the AGENT's environment, so that `git push` fails however it is written (`git -C dir
 * push`, `git --no-pager push`, a URL typed out), which a text rule on the command cannot promise. Every
 * HTTPS or SSH push address is rewritten to one that does not exist, and stored credentials are not offered.
 * gitAuthEnv drops every GIT_CONFIG_* variable, so the CLI's own pushes are not affected even when the agent
 * starts them. A guard rail, not a sandbox: a program that clears the variable gets round it.
 *
 * GIT_CONFIG_PARAMETERS (what `git -c` uses), not GIT_CONFIG_KEY_n: some agents drop variables named *KEY*.
 */
export function pushBlockEnv(): { GIT_CONFIG_PARAMETERS: string; GIT_TERMINAL_PROMPT: string; GCM_INTERACTIVE: string } {
  const to = "url.mvpb-push-blocked://.pushInsteadOf=";
  const entries = ["credential.helper=", `${to}https://`, `${to}http://`, `${to}ssh://`, `${to}git@`];
  return { GIT_CONFIG_PARAMETERS: entries.map((e) => `'${e}'`).join(" "), GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
}

/** Remotes are stored without credentials. */
export function assertCredentialFreeRemote(url: string): void {
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/@\s]+@/i.test(url) && !/^ssh:\/\/git@/i.test(url)) {
    throw new Error("Remote URL contains credentials. Remotes must be stored without credentials.");
  }
}

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * The settings a repository may have when git is run in it with the token. An agent writes to these
 * repositories, and their config can name programs for git to run (which inherit the token with the
 * environment) or send the request elsewhere. So this lists what is allowed, not what is dangerous:
 * a setting nobody thought of is refused.
 */
const SAFE_LOCAL_CONFIG = [
  /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|precomposeunicode|autocrlf|safecrlf|eol|longpaths|protecthfs|protectntfs|hidedotfiles|fscache|untrackedcache|quotepath|hookspath|fsmonitor|excludesfile|attributesfile)$/,
  /^remote\..+\.(url|fetch|prune|tagopt|gh-resolved)$/,
  /^branch\..+\.(remote|merge|rebase|vscode-merge-base|gh-merge-base)$/,
  /^(user\.(name|email|signingkey)|pull\.(rebase|ff)|push\.(default|autosetupremote|followtags)|init\.defaultbranch|gc\.auto|fetch\.prune|merge\.(conflictstyle|ff)|rebase\.(autostash|autosquash))$/,
  /^(color|advice)\./,
];

export function unsafeConfigKeys(names: string[]): string[] {
  return [...new Set(names.filter((n) => n && !SAFE_LOCAL_CONFIG.some((re) => re.test(n))))];
}

const carriesToken = (env: NodeJS.ProcessEnv | undefined): boolean =>
  !!env && Object.entries(env).some(([k, v]) => k.startsWith("GIT_CONFIG_KEY_") && !!v?.endsWith(".extraheader"));

/** Why git must not be run with the token in `cwd`, or undefined when it may. */
async function refusal(cwd: string): Promise<string | undefined> {
  if ((await spawnGit(["rev-parse", "--git-dir"], { cwd })).code !== 0) return undefined; // no repository, so no repository config
  const list = await spawnGit(["config", "--local", "--list", "--name-only", "-z"], { cwd });
  if (list.code !== 0) return `Not using your GitHub sign-in: the git config of ${cwd} could not be read.`;
  const bad = unsafeConfigKeys(list.stdout.split("\0"));
  if (bad.length === 0) return undefined;
  const shown = bad.slice(0, 5).map((k) => (k.length > 80 ? `${k.slice(0, 80)}...` : k));
  return `Not using your GitHub sign-in: the git config of ${cwd} has settings that could run a program or send the token elsewhere: ${shown.join(", ")}. Look at .git/config there, remove them, and run again.`;
}

export async function runGit(
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv },
): Promise<GitResult> {
  if (carriesToken(opts.env)) {
    const why = await refusal(opts.cwd);
    if (why) return { code: 128, stdout: "", stderr: why };
  }
  return spawnGit(args, opts);
}

function spawnGit(
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv },
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd: opts.cwd, env: opts.env ?? process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}
