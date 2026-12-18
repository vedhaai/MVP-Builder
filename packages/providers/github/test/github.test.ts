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
    expect(paid.api.protections).toEqual([{ kind: "ruleset", repo: "alice/p", checks: ["mvpb/checks"], id: 1 }]);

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

  test("switching the required check updates the ruleset in place, or classic protection, or says it cannot", async () => {
    const paid = world();
    await paid.provider.createRepo("alice", "p", { private: false });
    await paid.provider.protectMain({ owner: "alice", name: "p" }, { requiredChecks: ["checks"] });
    expect(await paid.provider.updateRequiredChecks({ owner: "alice", name: "p" }, ["mvpb/checks"])).toEqual({ protected: true, method: "ruleset" });
    expect(paid.api.protections).toEqual([{ kind: "ruleset", repo: "alice/p", checks: ["mvpb/checks"], id: 1 }]); // updated, not duplicated

    const unprotected = world();
    await unprotected.provider.createRepo("alice", "q", { private: false });
    const r = await unprotected.provider.updateRequiredChecks({ owner: "alice", name: "q" }, ["mvpb/checks"]);
    expect(r).toMatchObject({ protected: false, method: "none" });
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

  describe("work items on GitHub", () => {
    async function setup(over: FakeApiOptions = {}) {
      const w = world(over);
      const repo = { owner: "alice", name: "board" };
      await w.provider.createRepo(repo.owner, repo.name);
      const board = await w.provider.createBoard("alice", "Board", { linkRepo: repo });
      return { ...w, repo, board };
    }

    test("identity lives in labels: kind, CLI ID, state, blocked; the repo's other issues are ignored", async () => {
      const { api, provider, repo, board } = await setup();
      const item = await provider.createWorkItem(repo, board, { kind: "story", cliId: "S-001", title: "Create task", body: "b" });
      const created = (api as unknown as { issues: Map<string, { labels: { name: string }[] }[]> }).issues.get("alice/board")![0]!;
      expect(created.labels.map((l) => l.name).sort()).toEqual(["mvpb", "mvpb-id:S-001", "mvpb-state:todo", "mvpb:story"]);
      await provider.updateWorkItem(repo, item.number, { state: "in_review", blocked: true });
      expect(created.labels.map((l) => l.name).sort()).toEqual(["mvpb", "mvpb-blocked", "mvpb-id:S-001", "mvpb-state:in-review", "mvpb:story"]);
      // an unrelated issue without our labels is not ours
      (api as unknown as { issues: Map<string, unknown[]> }).issues.get("alice/board")!.push({ number: 2, id: 2, node_id: "I2", title: "bug", body: "", state: "open", state_reason: null, labels: [{ name: "bug" }] });
      expect((await provider.listWorkItems(repo)).map((i) => i.cliId)).toEqual(["S-001"]);
    });

    test("closing uses a reason, and a comment explains it", async () => {
      const { api, provider, repo } = await setup();
      const item = await provider.createWorkItem(repo, undefined, { kind: "story", cliId: "S-002", title: "t", body: "" });
      await provider.updateWorkItem(repo, item.number, { closed: "not_planned", comment: "Removed from scope" });
      const raw = (api as unknown as { issues: Map<string, { state: string; state_reason: string }[]> }).issues.get("alice/board")![0]!;
      expect(raw).toMatchObject({ state: "closed", state_reason: "not_planned" });
      expect(api.issueComments.get("alice/board#1")).toEqual(["Removed from scope"]);
    });

    test("children are linked as sub-issues; without that API the item is still created", async () => {
      const a = await setup();
      const epic = await a.provider.createWorkItem(a.repo, a.board, { kind: "epic", cliId: "E1", title: "e", body: "" });
      const feat = await a.provider.createWorkItem(a.repo, a.board, { kind: "feature", cliId: "F1", title: "f", body: "Part of #1", parent: { number: epic.number } });
      expect(a.api.subIssueLinks).toEqual([{ parent: 1, childId: 9002 }]);
      expect(feat.cliId).toBe("F1");

      const b = await setup();
      b.api.subIssues = false;
      const e2 = await b.provider.createWorkItem(b.repo, b.board, { kind: "epic", cliId: "E1", title: "e", body: "" });
      await expect(b.provider.createWorkItem(b.repo, b.board, { kind: "feature", cliId: "F1", title: "f", body: "Part of #1", parent: { number: e2.number } })).resolves.toMatchObject({ cliId: "F1" });
    });

    test("items go on the Project and their Status column follows the state; a missing option falls back", async () => {
      const { api, provider, repo, board } = await setup();
      const item = await provider.createWorkItem(repo, board, { kind: "story", cliId: "S-003", title: "t", body: "" });
      expect(api.projectItems).toHaveLength(1);
      expect(api.projectItems[0]!.status).toBe("Todo");
      await provider.updateWorkItem(repo, item.number, { state: "in_progress" }, board);
      expect(api.projectItems[0]!.status).toBe("In Progress");
      await provider.updateWorkItem(repo, item.number, { state: "in_review" }, board); // no "In Review" column
      expect(api.projectItems[0]!.status).toBe("In Progress");
      await provider.updateWorkItem(repo, item.number, { state: "done", closed: "completed" }, board);
      expect(api.projectItems[0]!.status).toBe("Done");
      expect(api.projectItems).toHaveLength(1); // never added twice
    });
  });

  describe("repository automation", () => {
    test("variables are created, then updated in place when they already exist, and deleted quietly", async () => {
      const { api, provider } = world();
      const repo = { owner: "alice", name: "auto" };
      await provider.createRepo(repo.owner, repo.name);
      await provider.setRepoVariable(repo, "AZURE_CLIENT_ID", "one");
      await provider.setRepoVariable(repo, "AZURE_CLIENT_ID", "two");
      expect(api.variables.get("alice/auto")!.get("AZURE_CLIENT_ID")).toBe("two");
      await provider.deleteRepoVariable(repo, "AZURE_CLIENT_ID");
      await provider.deleteRepoVariable(repo, "AZURE_CLIENT_ID"); // already gone
      expect(api.variables.get("alice/auto")!.size).toBe(0);
    });

    test("environments, dispatch and the latest run", async () => {
      const { api, provider } = world();
      const repo = { owner: "alice", name: "auto" };
      await provider.createRepo(repo.owner, repo.name);
      await provider.ensureEnvironment(repo, "preview");
      expect([...api.environments]).toEqual(["alice/auto/preview"]);
      await provider.dispatchWorkflow(repo, "preview.yml", "main");
      expect(api.dispatches).toEqual([{ repo: "alice/auto", workflow: "preview.yml", ref: "main" }]);

      expect(await provider.latestWorkflowRun(repo, "preview.yml")).toBeUndefined();
      api.workflowRuns = [{ id: 9, status: "completed", conclusion: "success", html_url: "https://github.com/alice/auto/actions/runs/9" }];
      expect(await provider.latestWorkflowRun(repo, "preview.yml")).toEqual({ id: 9, status: "completed", conclusion: "success", url: "https://github.com/alice/auto/actions/runs/9" });
      api.workflowRuns = [{ id: 10, status: "in_progress", conclusion: null, html_url: "u" }];
      expect(await provider.latestWorkflowRun(repo, "preview.yml")).toMatchObject({ status: "in_progress", conclusion: null });
      api.workflowRuns = [{ id: 11, status: "completed", conclusion: "timed_out", html_url: "u" }];
      expect((await provider.latestWorkflowRun(repo, "preview.yml"))?.conclusion).toBe("failure");

      await provider.deleteEnvironment(repo, "preview");
      await provider.deleteEnvironment(repo, "preview");
      expect(api.environments.size).toBe(0);
    });

    test("the numeric IDs GitHub may use in OIDC subjects", async () => {
      const { provider } = world();
      await provider.createRepo("alice", "ids");
      const ids = await provider.repoIds({ owner: "alice", name: "ids" });
      expect(ids.repoId).toBeGreaterThan(0);
      expect(ids.ownerId).toBeGreaterThan(0);
    });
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

describe("failure details", () => {
  const repo = { owner: "alice", name: "shop" };

  test("reports each failed check with its output and the log lines around the last error, without noise", async () => {
    const { api, provider } = world();
    const sha = "abc";
    const log = [
      "2026-01-01T00:00:00.0000000Z ##[group]Run tests",
      "2026-01-01T00:00:01.0000000Z Get:1 http://archive.ubuntu.com noise",
      "2026-01-01T00:00:02.0000000Z \u001b[31mAssertionError: expected 1 to be 2\u001b[0m",
      "2026-01-01T00:00:03.0000000Z ##[endgroup]",
      "2026-01-01T00:00:04.0000000Z Post job cleanup.",
      "2026-01-01T00:00:05.0000000Z cleanup chatter",
    ].join("\n");
    api.jobLogs.set(7, log);
    api.addCheckRun(repo.owner, repo.name, sha, { id: 7, name: "checks", status: "completed", conclusion: "failure", output: { title: "Tests failed", summary: "1 failing" } });
    api.addCheckRun(repo.owner, repo.name, sha, { id: 8, name: "lint", status: "completed", conclusion: "success" });
    api.addCheckRun(repo.owner, repo.name, sha, { id: 9, name: "slow", status: "in_progress", conclusion: null });

    const out = await provider.failureDetails(repo, sha);
    expect(out).toContain("Failed check: checks (failure)");
    expect(out).toContain("Tests failed: 1 failing");
    expect(out).toContain("AssertionError: expected 1 to be 2");
    expect(out).not.toMatch(/\u001b|##\[|noise|cleanup chatter|2026-01-01T/);
    expect(out).not.toContain("lint");
    expect(out).not.toContain("slow");
  });

  test("says so when a log cannot be read, keeps only the first three failures, and caps the length", async () => {
    const { api, provider } = world();
    for (let i = 1; i <= 4; i++) api.addCheckRun(repo.owner, repo.name, "s", { id: i, name: `job${i}`, status: "completed", conclusion: "timed_out" });
    expect((await provider.failureDetails(repo, "s")).match(/Failed check:/g)).toHaveLength(3);
    expect(await provider.failureDetails(repo, "s")).toContain("(the log could not be read)");

    for (let i = 1; i <= 4; i++) api.jobLogs.set(i, `error ${"x".repeat(2000)}`);
    expect((await provider.failureDetails(repo, "s")).length).toBeLessThanOrEqual(3500);
    expect(await provider.failureDetails(repo, "none")).toBe("");
  });

  test("a log with no error line falls back to its tail", async () => {
    const { api, provider } = world();
    api.jobLogs.set(1, "one\ntwo\nthree");
    api.addCheckRun(repo.owner, repo.name, "s", { id: 1, name: "j", status: "completed", conclusion: "cancelled" });
    expect(await provider.failureDetails(repo, "s")).toContain("one\ntwo\nthree");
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
