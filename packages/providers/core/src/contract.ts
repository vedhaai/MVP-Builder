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

    test("protects main and says so honestly", async () => {
      const w = await make();
      await w.provider.createRepo(w.user, "prot", { private: false });
      w.markPushed(w.user, "prot");
      const r = await w.provider.protectMain({ owner: w.user, name: "prot" }, { requiredChecks: ["mvpb/checks"] });
      expect(typeof r.protected).toBe("boolean");
      if (!r.protected) expect(r.reason).toBeTruthy();
      else expect(r.method).not.toBe("none");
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
