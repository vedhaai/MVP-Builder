import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FakeProvider, MemoryTokenStore, type GitResult } from "@mvpb/providers-core";
import { pollForToken, requestDeviceCode } from "@mvpb/provider-github";
import { buildProgram } from "../src/program.js";
import type { Services } from "../src/services.js";

const TOKEN = "gho_" + "z".repeat(36);

let dir: string;
let lines: string[];
let store: MemoryTokenStore;
let provider: FakeProvider;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mvpb-auth-"));
  lines = [];
  store = new MemoryTokenStore();
  provider = new FakeProvider();
  process.exitCode = undefined;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = undefined;
});

/** A GitHub that issues a device code, then a token after one pending poll. */
function githubFetch(scope = "repo,project,workflow") {
  let polls = 0;
  const f = async (url: string) => {
    if (url.endsWith("/login/device/code")) {
      return new Response(JSON.stringify({ device_code: "dc", user_code: "WXYZ-9999", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 }));
    }
    polls++;
    return new Response(JSON.stringify(polls < 2 ? { error: "authorization_pending" } : { access_token: TOKEN, token_type: "bearer", scope }));
  };
  return f;
}

function services(over: Partial<Services> = {}): Services {
  return {
    store,
    clientId: "test-client",
    fetch: githubFetch(),
    sleep: async () => {},
    providerFor: () => provider,
    requestDeviceCode,
    pollForToken,
    ...over,
  };
}

const run = (s: Services, ...args: string[]) =>
  buildProgram({ root: dir, out: (l) => lines.push(l), services: s }).parseAsync(["node", "mvpb", ...args]);
const all = () => lines.join("\n");

describe("login", () => {
  test("device flow: shows the code, stores the token in the keychain, never prints it", async () => {
    await run(services(), "login", "github");
    expect(all()).toContain("WXYZ-9999");
    expect(all()).toContain("https://github.com/login/device");
    expect(all()).toContain("Signed in to GitHub as alice");
    expect(await store.get("github")).toBe(TOKEN);
    expect(all()).not.toContain(TOKEN);
  });

  test("warns when the granted scopes are too narrow", async () => {
    await run(services({ fetch: githubFetch("repo") }), "login", "github");
    expect(all()).toContain("lacks scopes: project, workflow");
  });

  test("a disabled device flow gives an actionable message", async () => {
    const s = services({ fetch: async () => new Response(JSON.stringify({ error: "device_flow_disabled" })) });
    await expect(run(s, "login", "github")).rejects.toThrow(/Enable Device Flow/);
    expect(await store.get("github")).toBeUndefined();
  });

  test("azure is not available yet; logout removes the token", async () => {
    await expect(run(services(), "login", "azure")).rejects.toThrow(/after the GitHub build loop/);
    await store.set("github", TOKEN);
    await run(services(), "logout", "github");
    expect(await store.get("github")).toBeUndefined();
  });
});

describe("push", () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" });

  function repoWithRemote(remote: string, branch: string) {
    const work = join(dir, "work");
    execFileSync("git", ["init", "-b", "main", work]);
    writeFileSync(join(work, "a.txt"), "hi");
    git(work, "add", ".");
    git(work, "commit", "-m", "init");
    if (branch !== "main") git(work, "checkout", "-b", branch);
    git(work, "remote", "add", "origin", remote);
    return work;
  }

  test("pushes a story branch to a non-GitHub remote without any token", async () => {
    const bare = join(dir, "remote.git");
    execFileSync("git", ["init", "--bare", "-b", "main", bare]);
    const work = repoWithRemote(bare, "mvpb/S-001");
    await run(services(), "push", "--repo", work);
    expect(process.exitCode).toBeUndefined();
    expect(git(bare, "branch", "--list")).toContain("mvpb/S-001");
  });

  test("refuses to push main: agents work through PRs", async () => {
    const work = repoWithRemote(join(dir, "r.git"), "main");
    await expect(run(services(), "push", "--repo", work)).rejects.toThrow(/Refusing to push main/);
  });

  test("a GitHub remote without a saved token tells the user to sign in", async () => {
    const work = repoWithRemote("https://github.com/alice/demo.git", "mvpb/S-001");
    await expect(run(services(), "push", "--repo", work)).rejects.toThrow(/mvpb login github/);
  });

  test("a remote with embedded credentials is rejected", async () => {
    const work = repoWithRemote(`https://x-access-token:${TOKEN}@github.com/alice/demo.git`, "mvpb/S-001");
    await store.set("github", TOKEN);
    await expect(run(services(), "push", "--repo", work)).rejects.toThrow(/credentials/);
  });

  test("GitHub push: token only in the process environment, not args; output is redacted", async () => {
    const work = repoWithRemote("https://github.com/alice/demo.git", "mvpb/S-001");
    await store.set("github", TOKEN);
    const calls: { args: string[]; env?: NodeJS.ProcessEnv }[] = [];
    const fakeGit = async (args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv }): Promise<GitResult> => {
      calls.push({ args, ...(opts.env ? { env: opts.env } : {}) });
      if (args[0] === "push") return { code: 1, stdout: "", stderr: `fatal: bad creds ${TOKEN} AUTHORIZATION: basic abcdefgh==` };
      return execFileSync("git", ["-C", opts.cwd, ...args], { encoding: "utf8" }).trim()
        ? { code: 0, stdout: execFileSync("git", ["-C", opts.cwd, ...args], { encoding: "utf8" }), stderr: "" }
        : { code: 0, stdout: "", stderr: "" };
    };
    await run(services({ git: fakeGit }), "push", "--repo", work);

    const push = calls.find((c) => c.args[0] === "push")!;
    expect(push.args).toEqual(["push", "-u", "origin", "mvpb/S-001"]);
    expect(calls.every((c) => !c.args.join(" ").includes(TOKEN))).toBe(true);
    expect(push.env!["GIT_CONFIG_KEY_0"]).toBe("http.https://github.com/.extraheader");
    expect(push.env!["GIT_CONFIG_VALUE_0"]).toContain(Buffer.from(`x-access-token:${TOKEN}`).toString("base64"));
    expect(push.env!["GIT_TERMINAL_PROMPT"]).toBe("0");
    expect(process.exitCode).toBe(1);
    expect(all()).not.toContain(TOKEN);
    expect(all()).not.toContain("abcdefgh==");
    expect(readFileSync(join(work, ".git", "config"), "utf8")).not.toContain(TOKEN);
  });
});

describe("provider-check", () => {
  test("without --yes it only reads permissions", async () => {
    await store.set("github", TOKEN);
    await run(services(), "provider-check", "github", "--owner", "acme");
    expect(all()).toContain("Create repo under acme: yes");
    expect(all()).toContain("Re-run with --yes");
    expect(await provider.getRepo("acme", "anything")).toBeUndefined();
  });

  test("a locked org shows why, and creates nothing", async () => {
    await store.set("github", TOKEN);
    await run(services(), "provider-check", "github", "--owner", "locked", "--yes");
    expect(all()).toContain("Create repo under locked: no (");
    expect(all()).not.toContain("Repo created");
  });

  test("--yes creates a throwaway private repo and linked project and reports protection", async () => {
    await store.set("github", TOKEN);
    await run(services(), "provider-check", "github", "--owner", "alice", "--yes");
    expect(all()).toMatch(/Repo created: https:\/\/fake\.test\/alice\/mvpb-live-check-/);
    expect(all()).toContain("Project created and linked");
    expect(all()).toContain("Protect main: yes via ruleset");
    expect(all()).toContain("Delete the throwaway repo");
  });

  test("needs a saved token", async () => {
    await expect(run(services(), "provider-check", "github", "--owner", "alice")).rejects.toThrow(/mvpb login github/);
  });
});
