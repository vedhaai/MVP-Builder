import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { loadState } from "@mvpb/core";
import { FakeProvider, MemoryTokenStore, runGit, type GitResult } from "@mvpb/providers-core";
import { pollForToken, requestDeviceCode } from "@mvpb/provider-github";
import { buildProgram } from "../src/program.js";
import type { Services } from "../src/services.js";
import { DRAFT, put, validPlan, validSpec } from "./fixtures.js";

const TOKEN = "gho_" + "s".repeat(36);

let root: string;
let lines: string[];
let store: MemoryTokenStore;
let provider: FakeProvider;
let cloneCalls: string[][];

/** Clone creates a real local repo whose origin is the (credential-free) clone URL. */
const fakeGit: Services["git"] = async (args, opts): Promise<GitResult> => {
  if (args[0] === "clone") {
    cloneCalls.push(args);
    execFileSync("git", ["init", "-q", "-b", "main", args[2]!]);
    execFileSync("git", ["-C", args[2]!, "remote", "add", "origin", args[1]!]);
    return { code: 0, stdout: "", stderr: "warning: You appear to have cloned an empty repository." };
  }
  return runGit(args, opts);
};

const services = (): Services => ({
  store,
  clientId: "c",
  providerFor: () => provider,
  requestDeviceCode,
  pollForToken,
  git: fakeGit,
});

const run = (...args: string[]) =>
  buildProgram({ root, out: (l) => lines.push(l), services: services(), ask: async () => "approve" }).parseAsync(["node", "mvpb", ...args]);
const all = () => lines.join("\n");
const last = () => lines.at(-1)!;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "mvpb-setup-"));
  lines = [];
  cloneCalls = [];
  store = new MemoryTokenStore();
  provider = new FakeProvider();
  process.exitCode = undefined;
  await store.set("github", TOKEN);
  await run("init");
  put(root, `${DRAFT}/requirement.md`, "Build a team task tracker.");
  put(root, `${DRAFT}/product-spec.json`, validSpec);
  await run("done", "intake");
  put(root, `${DRAFT}/plan.json`, validPlan);
  await run("done", "plan");
  await run("approve");
  lines = [];
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  process.exitCode = undefined;
});

const origin = (dir: string) => execFileSync("git", ["-C", join(root, dir), "remote", "get-url", "origin"], { encoding: "utf8" }).trim();

describe("setup", () => {
  test("accepting all defaults: monorepo created, cloned into its subfolder, board made, drafts moved", async () => {
    await run("setup", "defaults");
    expect(all()).toContain("owner = alice");
    await run("setup", "apply");

    expect(await provider.getRepo("alice", "team-task-tracker")).toMatchObject({ empty: true });
    expect(existsSync(join(root, "team-task-tracker", ".git"))).toBe(true);
    expect(origin("team-task-tracker")).toBe("https://fake.test/alice/team-task-tracker.git");
    expect(existsSync(join(root, ".git"))).toBe(false); // the workspace is never a repo

    for (const f of ["requirement.md", "product-spec.json", "plan.json"]) {
      expect(existsSync(join(root, "team-task-tracker/openspec", f))).toBe(true);
      expect(existsSync(join(root, DRAFT, f))).toBe(false);
    }
    const s = loadState(root);
    expect(s.step).toBe("design");
    expect(s.setup["openspecDir"]).toBe("team-task-tracker/openspec");
    expect(s.setup["boardInfo"]).toMatchObject({ url: expect.stringContaining("https://") });
    expect(last()).toContain("Setup complete. Next: design");
  });

  test("moving the drafts does not invalidate the user's plan approval", async () => {
    await run("setup", "defaults");
    await run("setup", "apply");
    process.exitCode = undefined;
    await run("verify");
    expect(process.exitCode).toBeUndefined();
    expect(last()).toBe("Verified.");

    // ...but editing the approved plan afterwards is still caught
    put(root, "team-task-tracker/openspec/plan.json", "{}");
    await run("verify");
    expect(process.exitCode).toBe(1);
    expect(last()).toContain("approved files changed after approval");
  });

  test("separate layout with existing empty repos in an org the user cannot create repos in", async () => {
    for (const n of ["shop-spec", "shop-web", "shop-api"]) await provider.createRepo("acme", n);
    await run("setup", "answer", "platform", "github");
    await run("setup", "answer", "name", "shop");
    await run("setup", "answer", "owner", "acme");
    await run("setup", "answer", "repoMode", "use-existing");
    await run("setup", "answer", "layout", "separate");
    await run("setup", "defaults");
    await run("setup", "apply");

    for (const n of ["shop-spec", "shop-web", "shop-api"]) {
      expect(existsSync(join(root, n, ".git"))).toBe(true);
      expect(origin(n)).toBe(`https://fake.test/acme/${n}.git`);
    }
    expect(existsSync(join(root, "shop-spec/openspec/plan.json"))).toBe(true);
    expect(loadState(root).setup["openspecDir"]).toBe("shop-spec/openspec");
  });

  test("only offers what will work: creating repos in a locked org is refused with the reason", async () => {
    await run("setup", "answer", "platform", "github");
    await run("setup", "answer", "name", "shop");
    await run("setup", "answer", "owner", "locked");
    process.exitCode = undefined;
    await run("setup", "answer", "repoMode", "create-new");
    expect(process.exitCode).toBe(1);
    expect(last()).toContain("cannot create repos under locked");
  });

  test("a non-empty or missing existing repo is refused and nothing is cloned", async () => {
    await provider.createRepo("alice", "taken");
    provider.markPushed({ owner: "alice", name: "taken" });
    await run("setup", "answer", "platform", "github");
    await run("setup", "answer", "name", "taken");
    await run("setup", "answer", "owner", "alice");
    await run("setup", "answer", "repoMode", "use-existing");
    await run("setup", "defaults");
    await expect(run("setup", "apply")).rejects.toThrow(/not empty/);
    expect(cloneCalls).toHaveLength(0);
    expect(loadState(root).step).toBe("setup");
  });

  test("creating over an existing repo name is refused, not overwritten", async () => {
    await provider.createRepo("alice", "team-task-tracker");
    await run("setup", "defaults");
    await expect(run("setup", "apply")).rejects.toThrow(/already exists/);
  });

  test("re-running apply after a crash creates no duplicates", async () => {
    await run("setup", "defaults");
    // simulate a crash after repo creation but before clone/board: the action log has the repo entry
    await run("setup", "apply");
    const state = loadState(root);
    // go back to the setup step as if the final write was lost
    const { saveState } = await import("@mvpb/core");
    saveState(root, { ...state, step: "setup", setup: { ...state.setup, openspecDir: undefined } });
    rmSync(join(root, "team-task-tracker"), { recursive: true });
    lines = [];
    await run("setup", "apply");
    expect(cloneCalls).toHaveLength(2); // cloned again, but the repo and board were not created twice
    const log = readFileSync(join(root, ".mvpb/actions.jsonl"), "utf8").trim().split("\n");
    expect(log.filter((l) => l.includes("repo-main"))).toHaveLength(1);
    expect(log.filter((l) => l.includes(":board"))).toHaveLength(1);
  });

  test("not signed in: after choosing the platform, blocked with the command to run", async () => {
    await store.delete("github");
    await run("setup", "next", "--json");
    expect(JSON.parse(last())).toMatchObject({ kind: "question", question: { key: "platform" } });
    await run("setup", "answer", "platform", "github");
    await run("setup", "next", "--json");
    expect(JSON.parse(last())).toMatchObject({ kind: "blocked" });
    expect(all()).toContain("mvpb login github");
  });

  test("setup is only available after plan approval, and only once", async () => {
    await run("setup", "defaults");
    await run("setup", "apply");
    await expect(run("setup", "next")).rejects.toThrow(/Current step: design/);
  });

  test("the token never appears in output, remotes or the git config of a clone", async () => {
    await run("setup", "defaults");
    await run("setup", "apply");
    expect(all()).not.toContain(TOKEN);
    expect(readFileSync(join(root, "team-task-tracker/.git/config"), "utf8")).not.toContain(TOKEN);
    expect(cloneCalls.every((c) => !c.join(" ").includes(TOKEN))).toBe(true);
  });
});
