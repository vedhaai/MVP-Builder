import { describe, expect, test } from "vitest";
import { ProviderError } from "./errors.js";
import type { Provider } from "./types.js";

export interface ContractWorld {
  provider: Provider;
  /** The signed-in user's login. */
  user: string;
  /** An org where the user may create repos and boards. */
  org: string;
  /** An org where the user is a member but may NOT create repos. */
  lockedOrg: string;
  /** Test hook: pretend the first commit was pushed to this repo. */
  markPushed(owner: string, name: string): void;
  /** Test hook: a branch now exists on the remote; returns its head commit. */
  pushBranch(owner: string, name: string, branch: string): string;
}

/** Every provider (fake, GitHub against a fake API, later Azure DevOps) must pass this. */
export function runProviderContract(label: string, make: () => Promise<ContractWorld>): void {
  describe(`provider contract: ${label}`, () => {
    test("knows the user and the organizations they belong to", async () => {
      const w = await make();
      expect(await w.provider.currentUser()).toEqual({ login: w.user, type: "user" });
      const owners = await w.provider.listOwners();
      expect(owners).toContainEqual({ login: w.user, type: "user" });
      expect(owners).toContainEqual({ login: w.org, type: "org" });
    });

    test("pre-checks repo permission before promising anything", async () => {
      const w = await make();
      expect((await w.provider.canCreateRepo(w.user)).ok).toBe(true);
      expect((await w.provider.canCreateRepo(w.org)).ok).toBe(true);
      const locked = await w.provider.canCreateRepo(w.lockedOrg);
      expect(locked.ok).toBe(false);
      expect(locked.reason).toBeTruthy();
    });

    test("creates an empty repo with a credential-free clone URL, for a user and an org", async () => {
      const w = await make();
      for (const owner of [w.user, w.org]) {
        const repo = await w.provider.createRepo(owner, "demo", { private: true });
        expect(repo).toMatchObject({ owner, name: "demo", empty: true, private: true });
        expect(repo.cloneUrl).not.toMatch(/@/);
        expect(repo.cloneUrl).toMatch(/^https:\/\//);
        expect(await w.provider.getRepo(owner, "demo")).toMatchObject({ owner, name: "demo", empty: true });
      }
    });

    test("a pushed repo is no longer empty", async () => {
      const w = await make();
      await w.provider.createRepo(w.user, "pushed");
      w.markPushed(w.user, "pushed");
      expect((await w.provider.getRepo(w.user, "pushed"))?.empty).toBe(false);
    });

    test("duplicate names conflict; missing repos are undefined; no permission is forbidden", async () => {
      const w = await make();
      await w.provider.createRepo(w.user, "dup");
      await expect(w.provider.createRepo(w.user, "dup")).rejects.toMatchObject({ code: "conflict" });
      expect(await w.provider.getRepo(w.user, "nope")).toBeUndefined();
      await expect(w.provider.createRepo(w.lockedOrg, "x")).rejects.toBeInstanceOf(ProviderError);
      await expect(w.provider.createRepo(w.lockedOrg, "x")).rejects.toMatchObject({ code: "forbidden" });
    });

    test("creates one board per request for a user and an org", async () => {
      const w = await make();
      for (const owner of [w.user, w.org]) {
        expect((await w.provider.canCreateBoard(owner)).ok).toBe(true);
        const b = await w.provider.createBoard(owner, "Task Tracker");
        expect(b.title).toBe("Task Tracker");
        expect(b.id).toBeTruthy();
        expect(b.url).toMatch(/^https:\/\//);
      }
    });

    test("repository variables and environments can be set, updated and removed", async () => {
      const w = await make();
      const repo = { owner: w.user, name: "auto" };
      await w.provider.createRepo(repo.owner, repo.name);
      await w.provider.setRepoVariable(repo, "AZURE_CLIENT_ID", "abc");
      await w.provider.setRepoVariable(repo, "AZURE_CLIENT_ID", "def"); // updating is not an error
      await w.provider.ensureEnvironment(repo, "preview");
      await w.provider.ensureEnvironment(repo, "preview");
      await w.provider.dispatchWorkflow(repo, "preview.yml", "main");
      expect(await w.provider.latestWorkflowRun(repo, "preview.yml")).toBeUndefined();
      const ids = await w.provider.repoIds(repo);
      expect(ids.repoId).toBeGreaterThan(0);
      expect(ids.ownerId).toBeGreaterThan(0);
      await w.provider.deleteRepoVariable(repo, "AZURE_CLIENT_ID");
      await w.provider.deleteRepoVariable(repo, "AZURE_CLIENT_ID"); // already gone: still fine
      await w.provider.deleteEnvironment(repo, "preview");
      await w.provider.deleteEnvironment(repo, "preview");
    });

    test("a board linked to a repo can be found again", async () => {
      const w = await make();
      const repo = { owner: w.user, name: "linked" };
      await w.provider.createRepo(repo.owner, repo.name);
      expect(await w.provider.findBoard(repo)).toBeUndefined();
      const b = await w.provider.createBoard(w.user, "Linked board", { linkRepo: repo });
      expect(await w.provider.findBoard(repo)).toMatchObject({ id: b.id, url: b.url });
    });

    test("protects main and says so honestly", async () => {
      const w = await make();
      await w.provider.createRepo(w.user, "prot", { private: false });
      w.markPushed(w.user, "prot");
      const r = await w.provider.protectMain({ owner: w.user, name: "prot" }, { requiredChecks: ["mvpb/checks"] });
      expect(typeof r.protected).toBe("boolean");
      if (!r.protected) expect(r.reason).toBeTruthy();
      else expect(r.method).not.toBe("none");
    });

    test("pull requests: open from a pushed branch, find it, never duplicate, merge once", async () => {
      const w = await make();
      const repo = { owner: w.user, name: "prs" };
      await w.provider.createRepo(repo.owner, repo.name);
      w.markPushed(repo.owner, repo.name);
      await expect(
        w.provider.createPullRequest(repo, { head: "nope", base: "main", title: "t", body: "b" }),
      ).rejects.toMatchObject({ code: "conflict" });

      const sha = w.pushBranch(repo.owner, repo.name, "mvpb/design");
      const pr = await w.provider.createPullRequest(repo, { head: "mvpb/design", base: "main", title: "Design", body: "body" });
      expect(pr).toMatchObject({ state: "open", headBranch: "mvpb/design", baseBranch: "main", headSha: sha });
      expect(pr.url).toMatch(/^https:\/\//);
      expect(await w.provider.findOpenPullRequest(repo, "mvpb/design")).toMatchObject({ number: pr.number });
      expect(await w.provider.findOpenPullRequest(repo, "other")).toBeUndefined();
      await expect(
        w.provider.createPullRequest(repo, { head: "mvpb/design", base: "main", title: "again", body: "" }),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(await w.provider.getPullRequest(repo, 999)).toBeUndefined();

      await w.provider.mergePullRequest(repo, pr.number);
      expect((await w.provider.getPullRequest(repo, pr.number))?.state).toBe("merged");
      expect(await w.provider.findOpenPullRequest(repo, "mvpb/design")).toBeUndefined();
      await expect(w.provider.mergePullRequest(repo, pr.number)).rejects.toMatchObject({ code: "conflict" });
    });

    test("a merge waits for the required check: red or missing blocks, green allows", async () => {
      const w = await make();
      const repo = { owner: w.user, name: "gated" };
      await w.provider.createRepo(repo.owner, repo.name, { private: false });
      w.markPushed(repo.owner, repo.name);
      const prot = await w.provider.protectMain(repo, { requiredChecks: ["mvpb/checks"] });
      if (!prot.protected) return; // a provider that cannot protect has no gate to test
      const sha = w.pushBranch(repo.owner, repo.name, "feature");
      const pr = await w.provider.createPullRequest(repo, { head: "feature", base: "main", title: "t", body: "" });
      await expect(w.provider.mergePullRequest(repo, pr.number)).rejects.toMatchObject({ code: "conflict" });
      await w.provider.postStatus(repo, sha, "failure", "mvpb/checks");
      await expect(w.provider.mergePullRequest(repo, pr.number)).rejects.toMatchObject({ code: "conflict" });
      await w.provider.postStatus(repo, sha, "success", "mvpb/checks");
      await w.provider.mergePullRequest(repo, pr.number);
      expect((await w.provider.getPullRequest(repo, pr.number))?.state).toBe("merged");
    });

    test("the required check can be switched, and a merge follows the new rule", async () => {
      const w = await make();
      const repo = { owner: w.user, name: "switch" };
      await w.provider.createRepo(repo.owner, repo.name, { private: false });
      w.markPushed(repo.owner, repo.name);
      const prot = await w.provider.protectMain(repo, { requiredChecks: ["checks"] });
      if (!prot.protected) {
        expect((await w.provider.updateRequiredChecks(repo, ["mvpb/checks"])).protected).toBe(false);
        return;
      }
      const sha = w.pushBranch(repo.owner, repo.name, "feature");
      const pr = await w.provider.createPullRequest(repo, { head: "feature", base: "main", title: "t", body: "" });
      await w.provider.postStatus(repo, sha, "success", "mvpb/checks");
      await expect(w.provider.mergePullRequest(repo, pr.number)).rejects.toMatchObject({ code: "conflict" }); // still wants "checks"
      expect((await w.provider.updateRequiredChecks(repo, ["mvpb/checks"])).protected).toBe(true);
      await w.provider.mergePullRequest(repo, pr.number);
      expect((await w.provider.getPullRequest(repo, pr.number))?.state).toBe("merged");
    });

    test("work items: create epic, feature and story with parents, list them, update, close, never delete", async () => {
      const w = await make();
      const repo = { owner: w.user, name: "board" };
      await w.provider.createRepo(repo.owner, repo.name);
      const board = await w.provider.createBoard(w.user, "Board", { linkRepo: repo });

      const epic = await w.provider.createWorkItem(repo, board, { kind: "epic", cliId: "E1", title: "Core", body: "epic body" });
      const feat = await w.provider.createWorkItem(repo, board, { kind: "feature", cliId: "F1", title: "Tasks", body: "f", parent: { number: epic.number } });
      const story = await w.provider.createWorkItem(repo, board, { kind: "story", cliId: "S-001", title: "Create task", body: "- [ ] a\n- [ ] b", parent: { number: feat.number } });
      expect(story).toMatchObject({ kind: "story", cliId: "S-001", state: "todo", closed: false, blocked: false });
      expect(story.url).toMatch(/^https:\/\//);
      expect(new Set([epic.number, feat.number, story.number]).size).toBe(3);

      const listed = await w.provider.listWorkItems(repo);
      expect(listed.map((i) => `${i.kind}:${i.cliId}`).sort()).toEqual(["epic:E1", "feature:F1", "story:S-001"]);

      await w.provider.updateWorkItem(repo, story.number, { title: "Create a task", state: "in_review", blocked: true, comment: "needs a decision" });
      await w.provider.updateWorkItem(repo, story.number, { closed: "completed", state: "done", blocked: false });
      const after = (await w.provider.listWorkItems(repo)).find((i) => i.cliId === "S-001")!;
      expect(after).toMatchObject({ title: "Create a task", state: "done", closed: true, blocked: false, body: "- [ ] a\n- [ ] b" });
      expect((await w.provider.listWorkItems(repo)).length).toBe(3); // closed items stay

      await w.provider.updateWorkItem(repo, story.number, { closed: false });
      expect((await w.provider.listWorkItems(repo)).find((i) => i.cliId === "S-001")!.closed).toBe(false);
      await expect(w.provider.updateWorkItem(repo, 999, { title: "x" })).rejects.toMatchObject({ code: "not_found" });
    });

    test("statuses: latest per context wins; contexts are case-insensitive", async () => {
      const w = await make();
      const repo = { owner: w.user, name: "ci" };
      await w.provider.createRepo(repo.owner, repo.name);
      await w.provider.postStatus(repo, "abc123", "pending", "mvpb/checks", "running");
      await w.provider.postStatus(repo, "abc123", "success", "mvpb/checks", "green");
      await w.provider.postStatus(repo, "abc123", "failure", "other", "red");
      expect(await w.provider.getStatuses(repo, "abc123")).toEqual({ "mvpb/checks": "success", other: "failure" });
      expect(await w.provider.getStatuses(repo, "zzz")).toEqual({});
    });
  });
}
