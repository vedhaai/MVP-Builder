import { secretKinds } from "@mvpb/providers-core";
import type { GitRunner } from "./push.js";

export interface SecretFinding {
  file: string;
  /** Line in the new version of the file; absent for a file that should not be committed at all. */
  line?: number;
  kind: string;
}

/** Files that hold secrets by their nature. Examples and templates are fine. */
export const SECRET_FILES = [/(^|\/)\.env(rc)?(\.(?!example|sample|template|dist)[\w.-]+)?$/i, /\.(pem|key|pfx|p12|jks|keystore)$/i, /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i, /(^|\/)(credentials|service-account[\w-]*)\.json$/i, /(^|\/)\.(npmrc|pypirc|netrc)$/i];

/**
 * What may stop a push. The redaction patterns are broad on purpose (hiding too much is harmless); blocking
 * needs few false alarms, or people turn it off. So: provider keys and private keys only, plus a password in a
 * URL when the host is a real one (a test database on localhost or a compose service is not a leak).
 */
const BLOCKING = new Set(["GitHub token", "Anthropic API key", "OpenAI API key", "Google API key", "AWS access key", "npm token", "GitLab token", "Stripe key", "Slack token", "private key"]);
const URL_PASSWORD = /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:([^\s@/]{4,})@([a-z0-9.-]+)/gi;
const PLACEHOLDER = /^(\$|\{|<|%|\*+$|x+$|changeme|password|secret|example|test|postgres|root|admin|user)/i;

function blockingKinds(text: string): string[] {
  const kinds = secretKinds(text).filter((k) => BLOCKING.has(k));
  for (const m of text.matchAll(URL_PASSWORD)) {
    const host = m[2] ?? "";
    const local = host === "localhost" || /^(127\.|10\.|192\.168\.|0\.0\.0\.0)/.test(host) || !host.includes(".") || /\.(local|internal|test|example|invalid|localhost)$/i.test(host);
    if (!local && !PLACEHOLDER.test(m[1] ?? "")) kinds.push("password in a URL");
  }
  return kinds;
}

/** A line that carries this marker is a known fake (a test value, a documented example) and is skipped. */
export const ALLOW_MARKER = "mvpb:allow-secret";

/**
 * Look through everything a push would send (every commit, not just the final state: a key added and removed
 * in the same push is still in the history the remote receives) for secrets. Returns what and where, never the value.
 * Throws when there are commits but git cannot show them: what was not looked at must not count as clean.
 */
export async function scanOutgoing(git: GitRunner, cwd: string, branch: string, opts: { all?: boolean } = {}): Promise<SecretFinding[]> {
  const has = async (ref: string) => (await git(["rev-parse", "--verify", "--quiet", ref], { cwd }).catch(() => ({ code: 1 }))).code === 0;
  if (!(await has("HEAD"))) return []; // no commits (or not a repository): there is nothing to send
  const base = (await has(`refs/remotes/origin/${branch}`)) ? `origin/${branch}` : (await has("refs/remotes/origin/HEAD")) ? "origin/HEAD" : (await has("refs/remotes/origin/main")) ? "origin/main" : undefined;
  const range = base && !opts.all ? [`${base}..HEAD`] : ["HEAD"];
  // --no-renames: a renamed file is read as a new one, so its name and content are both checked.
  // A merge commit has no patch by default. "remerge" shows what was typed in while resolving it;
  // git older than 2.36 does not know it, and compares the merge with its first parent instead.
  const log = (merges: string) =>
    git(["log", "-p", "-U0", "--no-color", "--no-ext-diff", "--no-renames", "--diff-filter=AMT", `--diff-merges=${merges}`, "--format=", ...range], { cwd }).catch(() => undefined);
  let r = await log("remerge");
  if (!r || r.code !== 0) r = await log("first-parent");
  if (!r || r.code !== 0) throw new Error(`git could not show the commits to be sent${r?.stderr ? `: ${r.stderr.trim()}` : ""}`);
  const found: SecretFinding[] = [];
  const seen = new Set<string>();
  const add = (f: SecretFinding) => {
    const key = `${f.file}:${f.line ?? ""}:${f.kind}`;
    if (!seen.has(key)) {
      seen.add(key);
      found.push(f);
    }
  };
  let file = "";
  let line = 0;
  for (const text of r.stdout.split(/\r?\n/)) {
    if (text.startsWith("diff --git ")) {
      file = / b\/(.+)$/.exec(text)?.[1] ?? "";
      line = 0;
      if (SECRET_FILES.some((re) => re.test(file))) add({ file, kind: "a file that holds secrets" });
    } else if (text.startsWith("@@")) {
      line = Number(/\+(\d+)/.exec(text)?.[1] ?? 0) - 1;
    } else if (text.startsWith("+") && !text.startsWith("+++")) {
      line++;
      if (text.includes(ALLOW_MARKER) || text.length > 4000) continue;
      for (const kind of blockingKinds(text.slice(1))) add({ file, line, kind });
    }
  }
  return found;
}

export function describeFindings(found: SecretFinding[]): string {
  const shown = found.slice(0, 10).map((f) => `  ${f.file}${f.line ? `:${f.line}` : ""}: ${f.kind}`);
  return [
    `Not pushed: ${found.length} possible secret${found.length === 1 ? "" : "s"} in what would be sent (values are not shown):`,
    ...shown,
    ...(found.length > shown.length ? [`  ...and ${found.length - shown.length} more`] : []),
    "Remove them, read them from environment variables instead, and make sure the file is in .gitignore. A secret that was committed (even if you delete it later in the same push) has to be rewritten out of the history: git reset --soft to before the commit, recommit without it, then push again. If a key was ever real, revoke it and make a new one. A known fake (a test value) can carry the marker \"" + ALLOW_MARKER + "\" on its line.",
  ].join("\n");
}
