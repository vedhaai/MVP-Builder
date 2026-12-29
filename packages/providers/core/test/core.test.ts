import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runProviderContract } from "../src/contract.js";
import {
  FakeProvider,
  ProviderError,
  assertCredentialFreeRemote,
  basicAuthHeader,
  gitAuthEnv,
  pushBlockEnv,
  redact,
  runGit,
  unsafeConfigKeys,
  withRetry,
} from "../src/index.js";

runProviderContract("in-memory fake", async () => {
  const provider = new FakeProvider();
  return {
    provider,
    user: "alice",
    org: "acme",
    lockedOrg: "locked",
    markPushed: (owner, name) => provider.markPushed({ owner, name }),
    pushBranch: (owner, name, branch) => provider.pushBranch({ owner, name }, branch),
  };
});

describe("fake plan limits", () => {
  test("reports protection as unavailable instead of pretending", async () => {
    const p = new FakeProvider({ protectionUnavailableForPrivate: true });
    await p.createRepo("alice", "priv", { private: true });
    const r = await p.protectMain({ owner: "alice", name: "priv" });
    expect(r).toMatchObject({ protected: false, method: "none" });
    expect(r.reason).toMatch(/plan/);
  });
});

describe("retry", () => {
  const err = (code: ConstructorParameters<typeof ProviderError>[0], ms?: number) => new ProviderError(code, code, ms);

  test("waits for the rate-limit reset, then succeeds", async () => {
    const waits: number[] = [];
    let n = 0;
    const out = await withRetry(
      async () => {
        if (++n === 1) throw err("rate_limited", 2500);
        return "ok";
      },
      { sleep: async (ms) => void waits.push(ms) },
    );
    expect(out).toBe("ok");
    expect(waits).toEqual([2500]);
  });

  test("backs off with jitter on outages, then gives up with the last error", async () => {
    const waits: number[] = [];
    await expect(
      withRetry(
        async () => {
          throw err("unavailable");
        },
        { maxAttempts: 3, sleep: async (ms) => void waits.push(ms), random: () => 0.5 },
      ),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(waits).toEqual([750, 1500]);
  });

  test("does not retry other errors, or waits longer than the cap", async () => {
    let n = 0;
    await expect(withRetry(async () => { n++; throw err("forbidden"); })).rejects.toMatchObject({ code: "forbidden" });
    expect(n).toBe(1);
    await expect(
      withRetry(async () => { throw err("rate_limited", 99 * 60_000); }, { sleep: async () => {} }),
    ).rejects.toMatchObject({ code: "rate_limited" });
  });
});

describe("git credential handling", () => {
  const TOKEN = "gho_" + "a".repeat(36);
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "mvpb-git-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("env injects the header for one host, resets helpers, disables prompts", () => {
    const env = gitAuthEnv({
      baseUrl: "https://github.com/",
      header: basicAuthHeader("x-access-token", TOKEN),
      base: { PATH: "p", GIT_CONFIG_COUNT: "9", GIT_CONFIG_KEY_0: "stale" },
    });
    expect(env["GIT_CONFIG_COUNT"]).toBe("8");
    expect(env["GIT_CONFIG_KEY_0"]).toBe("http.https://github.com/.extraheader");
    expect(env["GIT_CONFIG_VALUE_0"]).toMatch(/^AUTHORIZATION: basic /);
    expect(env["GIT_CONFIG_KEY_1"]).toBe("credential.helper");
    expect(env["GIT_CONFIG_VALUE_1"]).toBe("");
    expect(env["GIT_TERMINAL_PROMPT"]).toBe("0");
    expect(env["PATH"]).toBe("p");
  });

  test("rejects remotes that embed credentials", () => {
    expect(() => assertCredentialFreeRemote(`https://x-access-token:${TOKEN}@github.com/a/b.git`)).toThrow(/credentials/);
    expect(() => assertCredentialFreeRemote("https://user@github.com/a/b.git")).toThrow(/credentials/);
    expect(() => assertCredentialFreeRemote("https://github.com/a/b.git")).not.toThrow();
    expect(() => assertCredentialFreeRemote("git@github.com:a/b.git")).not.toThrow();
  });

  test("a real git push with injected env leaves no token in .git/config or the command line", async () => {
    const remote = join(dir, "remote.git");
    const work = join(dir, "work");
    execFileSync("git", ["init", "--bare", "-b", "main", remote]);
    execFileSync("git", ["init", "-b", "main", work]);
    writeFileSync(join(work, "a.txt"), "hi");
    const g = (args: string[]) => execFileSync("git", ["-C", work, "-c", "user.email=t@t", "-c", "user.name=t", ...args]);
    g(["add", "."]);
    g(["commit", "-m", "init"]);
    g(["remote", "add", "origin", remote]);

    const env = gitAuthEnv({ baseUrl: "https://github.com/", header: basicAuthHeader("x-access-token", TOKEN) });
    const args = ["push", "-u", "origin", "main"];
    expect(args.join(" ")).not.toContain(TOKEN);
    const r = await runGit(args, { cwd: work, env });
    expect(r.code).toBe(0);

    const config = readFileSync(join(work, ".git", "config"), "utf8");
    expect(config).not.toContain(TOKEN);
    expect(config).not.toContain(Buffer.from(`x-access-token:${TOKEN}`).toString("base64"));
    expect(config).not.toMatch(/extraheader|helper/);
  });
});

describe("redaction", () => {
  test("removes token shapes, auth headers and exact secrets", () => {
    const t = "ghp_" + "b".repeat(36);
    const out = redact(`push failed: ${t}\nAUTHORIZATION: basic eHg6dG9rZW4=\naccess_token=abc123def&x=1 custom-secret-value`, [
      "custom-secret-value",
    ]);
    expect(out).not.toContain(t);
    expect(out).not.toContain("eHg6dG9rZW4=");
    expect(out).not.toContain("abc123def");
    expect(out).not.toContain("custom-secret-value");
    expect(out).toContain("[redacted]");
  });

  test("removes other providers' key shapes, JWTs, private keys, connection strings and URL passwords", () => {
    const samples = [
      "sk-ant-api03-" + "a".repeat(40),
      "sk-proj-" + "b".repeat(40),
      "AIza" + "c".repeat(35),
      "AKIA" + "D".repeat(16),
      "npm_" + "e".repeat(36),
      "glpat-" + "f".repeat(20),
      "sk_live_" + "g".repeat(24),
      "xoxb-" + "1234567890-abcdef",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk123",
      "-----BEGIN RSA PRIVATE KEY-----" + String.fromCharCode(10) + "MIIBOgIBAAJBAK" + String.fromCharCode(10) + "-----END RSA PRIVATE KEY-----",
      "AccountKey=Zm9vYmFyYmF6cXV4Zm9vYmFy==",
      "client_secret=hunter2hunter2",
    ];
    for (const s of samples) expect(redact(`failed: ${s} end`), s).not.toMatch(/hunter2|AKIADDD|MIIBOg|Zm9vYmFy|sk-ant-api03-a|sk-proj-b|eyJzdWIi/);
    const url = redact("clone https://ada:s3cretpass@example.com/r.git failed");
    expect(url).not.toContain("s3cretpass");
    expect(url).toContain("https://ada:[redacted]@example.com/r.git");
    expect(redact("a normal line, user@example.com and https://example.com/path")).toBe("a normal line, user@example.com and https://example.com/path");
  });
});

test("a hook in the repository does not run during an authenticated git call, so it cannot read the token", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mvpb-hook-"));
  try {
    const env = gitAuthEnv({ baseUrl: "https://github.com/", header: basicAuthHeader("x-access-token", "not-a-real-token") });
    const git = async (args: string[], e?: NodeJS.ProcessEnv) => expect((await runGit(args, { cwd: dir, ...(e ? { env: e } : {}) })).code, args.join(" ")).toBe(0);
    await git(["init", "-q", "work"]);
    await git(["init", "-q", "--bare", "remote.git"]);
    const work = join(dir, "work");
    writeFileSync(join(work, ".git", "hooks", "pre-push"), "#!/bin/sh\necho ran > hook-ran\n", { mode: 0o755 });
    await git(["-C", "work", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "c"]);
    await git(["-C", "work", "push", "-q", "../remote.git", "HEAD:refs/heads/a"]);
    expect(existsSync(join(work, "hook-ran")), "the hook runs on an ordinary push").toBe(true);
    rmSync(join(work, "hook-ran"));
    await git(["-C", "work", "push", "-q", "../remote.git", "HEAD:refs/heads/b"], env);
    expect(existsSync(join(work, "hook-ran"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("the agent cannot push", () => {
  let dir = "";
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "mvpb-block-"));
    await runGit(["init", "-q", "w"], { cwd: dir });
    await runGit(["-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-q", "--allow-empty", "-m", "x"], { cwd: join(dir, "w") });
    await runGit(["remote", "add", "origin", "https://example.invalid/a/b.git"], { cwd: join(dir, "w") });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test.each([
    ["-C", ["-C", "w", "push", "origin", "HEAD"]],
    ["--no-pager", ["-C", "w", "--no-pager", "push", "origin", "HEAD"]],
    ["a typed https URL", ["-C", "w", "push", "https://example.invalid/a/b.git", "HEAD"]],
    ["a typed ssh URL", ["-C", "w", "push", "git@example.invalid:a/b.git", "HEAD"]],
  ])("push fails when written with %s", async (_name, args) => {
    const r = await runGit(args, { cwd: dir, env: { ...process.env, ...pushBlockEnv() } });
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain("mvpb-push-blocked");
  });

  test("the CLI's authenticated git drops the block", () => {
    const env = gitAuthEnv({ baseUrl: "https://github.com/", header: "h", base: { ...pushBlockEnv() } });
    expect(env["GIT_CONFIG_PARAMETERS"]).toBeUndefined();
  });
});

describe("the token is not used where the repository's config could take it", () => {
  let dir = "";
  const env = () => gitAuthEnv({ baseUrl: "https://github.com/", header: basicAuthHeader("x-access-token", "not-a-real-token") });
  const add = (config: string) => appendFileSync(join(dir, ".git", "config"), config);
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "mvpb-config-"));
    await runGit(["init", "-q", "."], { cwd: dir });
    await runGit(["remote", "add", "origin", "https://github.com/example/none.git"], { cwd: dir });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("a program named by the config does not run", async () => {
    writeFileSync(join(dir, "p.sh"), "echo ran > ran\n");
    add('[protocol "ext"]\n\tallow = always\n[url "ext::sh p.sh "]\n\tinsteadOf = https://github.com/\n');
    const r = await runGit(["fetch", "origin"], { cwd: dir, env: env() });
    expect(r.code).toBe(128);
    expect(r.stderr).toContain("Not using your GitHub sign-in");
    expect(existsSync(join(dir, "ran"))).toBe(false);
  });

  test.each([
    ["a proxy", "[http]\n\tproxy = http://127.0.0.1:1\n"],
    ["no certificate check", "[http]\n\tsslVerify = false\n"],
    ["a push address", '[remote "origin"]\n\tpushurl = https://example.invalid/x.git\n'],
    ["an included file", "[include]\n\tpath = other\n"],
    ["an ssh command", "[core]\n\tsshCommand = sh p.sh\n"],
  ])("refuses %s", async (_name, config) => {
    add(config);
    const r = await runGit(["fetch", "origin"], { cwd: dir, env: env() });
    expect(r.stderr).toContain("Not using your GitHub sign-in");
  });

  test("what git, editors and gh write themselves is allowed", () => {
    expect(unsafeConfigKeys(["core.repositoryformatversion", "core.ignorecase", "remote.origin.url", "remote.origin.fetch", "branch.story/S-001.merge", "branch.main.vscode-merge-base", "user.email", "remote.origin.gh-resolved", ""])).toEqual([]);
  });

  test("without the token, git runs as usual", async () => {
    add("[http]\n\tproxy = http://127.0.0.1:1\n");
    expect((await runGit(["status"], { cwd: dir })).code).toBe(0);
  });
});
