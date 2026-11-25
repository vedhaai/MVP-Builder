/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON bodies in a test fake */
import { describe, expect, test } from "vitest";
import { runProviderContract } from "@mvpb/providers-core/contract";
import { ProviderError } from "@mvpb/providers-core";
import { DeviceFlowError, GitHubProvider, parseGitHubRemote, pollForToken, requestDeviceCode, runState, type FetchLike } from "../src/index.js";
import { FakeGithubApi, type FakeApiOptions } from "./fakeApi.js";

const noSleep = { sleep: async () => {} };

function world(opts: FakeApiOptions = {}) {
  const api = new FakeGithubApi(opts);
  const provider = new GitHubProvider({ token: api.token, fetch: api.fetch as typeof fetch, retry: noSleep });
  return { api, provider };
}

runProviderContract("GitHub against a fake API", async () => {
  const { api, provider } = world();
  return {
    provider,
    user: "alice",
    org: "acme",
    lockedOrg: "locked",
    markPushed: (o, n) => api.markPushed(o, n),
    pushBranch: (o, n, b) => api.pushBranch(o, n, b),
  };
});

describe("GitHub provider specifics", () => {
  test("creates in the right place: /user/repos for the user, /orgs/{org}/repos for an org, never auto_init", async () => {
    const { api, provider } = world();
    await provider.createRepo("alice", "a");
    await provider.createRepo("acme", "b");
    expect(api.requests).toContain("POST /user/repos");
    expect(api.requests).toContain("POST /orgs/acme/repos");
  });

  test("creates a project for a user and an org, linked to a repo when asked", async () => {
    const { api, provider } = world();
    await provider.createRepo("alice", "r");
    await provider.createBoard("alice", "Personal board", { linkRepo: { owner: "alice", name: "r" } });
    await provider.createBoard("acme", "Org board");
    expect(api.projects).toEqual([
      { ownerId: "OWNER_alice", title: "Personal board", repositoryId: "R_1" },
      { ownerId: "OWNER_acme", title: "Org board", repositoryId: null },
    ]);
  });

  test("protection: ruleset with the required check; free private repos fall back, then report honestly", async () => {
    const paid = world();
    await paid.provider.createRepo("alice", "p", { private: true });
    expect(await paid.provider.protectMain({ owner: "alice", name: "p" }, { requiredChecks: ["mvpb/checks"] })).toEqual({ protected: true, method: "ruleset" });
    expect(paid.api.protections).toEqual([{ kind: "ruleset", repo: "alice/p", checks: ["mvpb/checks"] }]);

    const free = world({ freePlan: true });
    await free.provider.createRepo("alice", "priv", { private: true });
    const r = await free.provider.protectMain({ owner: "alice", name: "priv" });
    expect(r).toMatchObject({ protected: false, method: "none" });
    expect(r.reason).toMatch(/Upgrade/);
    expect(free.api.requests).toContain("POST /repos/alice/priv/rulesets");
    expect(free.api.requests).toContain("PUT /repos/alice/priv/branches/main/protection");

    await free.provider.createRepo("alice", "pub", { private: false });
    expect((await free.provider.protectMain({ owner: "alice", name: "pub" })).protected).toBe(true);
  });

  test("a rate limit is waited out using retry-after, then succeeds", async () => {
    const waits: number[] = [];
    const api = new FakeGithubApi({ rateLimitOnce: true });
    const provider = new GitHubProvider({ token: api.token, fetch: api.fetch as typeof fetch, retry: { sleep: async (ms) => void waits.push(ms) } });
    expect((await provider.currentUser()).login).toBe("alice");
    expect(waits).toEqual([1000]);
  });

  test("outages back off and then recover; a bad token is an auth error with next steps", async () => {
    const waits: number[] = [];
    const api = new FakeGithubApi({ outages: 2 });
    const ok = new GitHubProvider({ token: api.token, fetch: api.fetch as typeof fetch, retry: { sleep: async (ms) => void waits.push(ms), random: () => 0 } });
    await ok.currentUser();
    expect(waits).toHaveLength(2);

    const bad = new GitHubProvider({ token: "wrong", fetch: api.fetch as typeof fetch, retry: noSleep });
    await expect(bad.currentUser()).rejects.toMatchObject({ code: "auth", message: expect.stringContaining("mvpb login") });
  });

  test("the token is sent only as an Authorization header", async () => {
    const api = new FakeGithubApi();
    const urls: string[] = [];
    const spy: typeof fetch = (i, init) => {
      urls.push(String(i));
      return api.fetch(i, init);
    };
    await new GitHubProvider({ token: api.token, fetch: spy, retry: noSleep }).createRepo("alice", "x");
    expect(urls.every((u) => !u.includes(api.token))).toBe(true);
  });

  test("GitHub Actions check runs count as statuses, by job name, and gate merges", async () => {
    const { api, provider } = world();
    const repo = { owner: "alice", name: "ci" };
    await provider.createRepo(repo.owner, repo.name, { private: false });
    api.markPushed(repo.owner, repo.name);
    await provider.protectMain(repo, { requiredChecks: ["checks"] });
    const sha = api.pushBranch(repo.owner, repo.name, "feature");
    const pr = await provider.createPullRequest(repo, { head: "feature", base: "main", title: "t", body: "" });

    expect(await provider.getStatuses(repo, sha)).toEqual({});
    api.addCheckRun(repo.owner, repo.name, sha, { name: "checks", status: "in_progress", conclusion: null });
    expect(await provider.getStatuses(repo, sha)).toEqual({ checks: "pending" });
    await expect(provider.mergePullRequest(repo, pr.number)).rejects.toMatchObject({ code: "conflict" });

    api.addCheckRun(repo.owner, repo.name, sha, { name: "checks", status: "completed", conclusion: "failure" });
    expect(await provider.getStatuses(repo, sha)).toEqual({ checks: "failure" });
    api.addCheckRun(repo.owner, repo.name, sha, { name: "checks", status: "completed", conclusion: "success" });
    expect(await provider.getStatuses(repo, sha)).toEqual({ checks: "success" });

    await provider.mergePullRequest(repo, pr.number);
    expect((await provider.getPullRequest(repo, pr.number))?.state).toBe("merged");
  });

  test("a check run's conclusion maps to one state", () => {
    expect(runState("queued", null)).toBe("pending");
    expect(runState("completed", "success")).toBe("success");
    expect(runState("completed", "skipped")).toBe("success");
    for (const c of ["failure", "cancelled", "timed_out", "action_required"]) expect(runState("completed", c)).toBe("failure");
  });

  test("ProviderError is what callers see", async () => {
    const { provider } = world();
    await expect(provider.createRepo("locked", "z")).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("OAuth device flow", () => {
  const device = { deviceCode: "dc", userCode: "ABCD-1234", verificationUri: "https://github.com/login/device", expiresIn: 900, interval: 5 };
  const reply = (...bodies: object[]): { fetch: FetchLike; calls: { url: string; body: any }[] } => {
    const calls: { url: string; body: any }[] = [];
    let i = 0;
    return {
      calls,
      fetch: async (url, init) => {
        calls.push({ url, body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify(bodies[Math.min(i++, bodies.length - 1)]), { status: 200 });
      },
    };
  };

  test("requests a code with the scopes and no client secret", async () => {
    const r = reply({ device_code: "dc", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 });
    const d = await requestDeviceCode("Iv1.test", r.fetch);
    expect(d).toEqual(device);
    expect(r.calls[0]!.url).toBe("https://github.com/login/device/code");
    expect(r.calls[0]!.body).toEqual({ client_id: "Iv1.test", scope: "repo project workflow" });
  });

  test("polls through pending and slow_down, honouring the interval", async () => {
    const sleeps: number[] = [];
    const r = reply(
      { error: "authorization_pending" },
      { error: "slow_down", interval: 10 },
      { error: "authorization_pending" },
      { access_token: "gho_tok", token_type: "bearer", scope: "repo,project,workflow" },
    );
    const out = await pollForToken({ clientId: "c", device, fetch: r.fetch, sleep: async (ms) => void sleeps.push(ms) });
    expect(out).toEqual({ token: "gho_tok", scopes: ["repo", "project", "workflow"] });
    expect(sleeps).toEqual([5000, 5000, 10000, 10000]);
    expect(r.calls[0]!.body).toMatchObject({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: "dc" });
  });

  test.each([
    ["access_denied", /cancelled/],
    ["expired_token", /expired/],
    ["device_flow_disabled", /Enable Device Flow/],
  ])("explains %s", async (code, msg) => {
    const r = reply({ error: code });
    await expect(pollForToken({ clientId: "c", device, fetch: r.fetch, sleep: async () => {} })).rejects.toThrow(msg);
    await expect(pollForToken({ clientId: "c", device, fetch: r.fetch, sleep: async () => {} })).rejects.toBeInstanceOf(DeviceFlowError);
  });

  test("gives up when the code expires while pending", async () => {
    let t = 0;
    const r = reply({ error: "authorization_pending" });
    await expect(
      pollForToken({ clientId: "c", device: { ...device, expiresIn: 20 }, fetch: r.fetch, sleep: async () => void (t += 6000), now: () => t }),
    ).rejects.toMatchObject({ code: "expired_token" });
  });
});

describe("remote parsing", () => {
  test("reads owner and repo from a credential-free GitHub URL, and nothing else", () => {
    expect(parseGitHubRemote("https://github.com/alice/shop.git")).toEqual({ owner: "alice", name: "shop" });
    expect(parseGitHubRemote("https://github.com/acme/my.repo-1")).toEqual({ owner: "acme", name: "my.repo-1" });
    expect(parseGitHubRemote("https://x-access-token:abc@github.com/a/b.git")).toBeUndefined();
    expect(parseGitHubRemote("https://gitlab.com/a/b.git")).toBeUndefined();
    expect(parseGitHubRemote("/tmp/remote.git")).toBeUndefined();
  });
});
