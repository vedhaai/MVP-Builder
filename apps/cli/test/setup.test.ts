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
let pushCalls: { args: string[]; cwd: string; env?: NodeJS.ProcessEnv }[];
const fakeGit: Services["git"] = async (args, opts): Promise<GitResult> => {
  if (args[0] === "push") {
    pushCalls.push({ args, cwd: opts.cwd, ...(opts.env ? { env: opts.env } : {}) });
    const url = execFileSync("git", ["-C", opts.cwd, "remote", "get-url", "origin"], { encoding: "utf8" }).trim();
    const [owner, name] = url.replace("https://fake.test/", "").replace(".git", "").split("/");
    provider.markPushed({ owner: owner!, name: name! });
    return { code: 0, stdout: "", stderr: "" };
  }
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
  pushCalls = [];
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

    expect(await provider.getRepo("alice", "team-task-tracker")).toMatchObject({ empty: false }); // scaffold pushed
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


  test("scaffold: the template is committed once and pushed to main, with openspec files included", async () => {
    await run("setup", "defaults");
    await run("setup", "apply");
    const repo = join(root, "team-task-tracker");
    for (const f of ["apps/api/src/app.ts", "apps/web/src/pages/Home.tsx", "mvpb.json", "pnpm-lock.yaml", ".gitignore", ".github/workflows/ci.yml", "openspec/plan.json"]) {
      expect(existsSync(join(repo, f)), f).toBe(true);
    }
    expect(readFileSync(join(repo, "apps/web/src/pages/Home.tsx"), "utf8")).toContain("Team Task Tracker</h1>");
    const log = execFileSync("git", ["-C", repo, "log", "--format=%s"], { encoding: "utf8" }).trim().split("\n");
    expect(log).toEqual(["chore: scaffold from react-node-postgres template"]);
    const tracked = execFileSync("git", ["-C", repo, "ls-files"], { encoding: "utf8" });
    expect(tracked).toContain("openspec/product-spec.json");
    expect(tracked).not.toContain("node_modules");
    expect(pushCalls).toHaveLength(1);
    expect(pushCalls[0]!.args).toEqual(["push", "-u", "origin", "main"]);
    expect((await provider.getRepo("alice", "team-task-tracker"))?.empty).toBe(false);
  });

  test("main is protected after the first push, requiring the CI check", async () => {
    await run("setup", "defaults");
    await run("setup", "apply");
    expect(provider.protectedRepos.get("alice/team-task-tracker")).toEqual(["checks"]);
    expect(loadState(root).setup["ciMode"]).toBe("actions");
  });

  test("separate layout: every repo is scaffolded; the spec repo needs no status check", async () => {
    await run("setup", "answer", "platform", "github");
    await run("setup", "answer", "name", "shop");
    await run("setup", "answer", "owner", "alice");
    await run("setup", "answer", "repoMode", "create-new");
    await run("setup", "answer", "layout", "separate");
    await run("setup", "defaults");
    await run("setup", "apply");
    expect(existsSync(join(root, "shop-api/migrations/001_init.sql"))).toBe(true);
    expect(existsSync(join(root, "shop-web/e2e/support.ts"))).toBe(true);
    expect(existsSync(join(root, "shop-spec/openspec/plan.json"))).toBe(true);
    expect(readFileSync(join(root, "shop-web/README.md"), "utf8")).toContain("https://github.com/alice/shop-spec");
    expect(pushCalls).toHaveLength(3);
    expect(provider.protectedRepos.get("alice/shop-spec")).toEqual([]);
    expect(provider.protectedRepos.get("alice/shop-web")).toEqual(["checks"]);
    expect(provider.protectedRepos.get("alice/shop-api")).toEqual(["checks"]);
  });

  test("a requirement for a static website suggests the static stack, and setup scaffolds a site with no API", async () => {
    put(root, `${DRAFT}/requirement.md`, "Build a static website for my bakery.");
    await run("setup", "next", "--json");
    await run("setup", "answer", "platform", "github");
    await run("setup", "answer", "name", "bakery");
    await run("setup", "answer", "owner", "alice");
    await run("setup", "answer", "repoMode", "create-new");
    await run("setup", "answer", "layout", "monorepo");
    lines = [];
    await run("setup", "next", "--json");
    const q = JSON.parse(all()) as { question: { key: string; default: string } };
    expect(q.question).toMatchObject({ key: "stack", default: "react-static" });

    await run("setup", "defaults");
    await run("setup", "apply");
    expect(loadState(root).setup["stack"]).toBe("react-static");
    expect(existsSync(join(root, "bakery/src/pages/Home.tsx"))).toBe(true);
    expect(existsSync(join(root, "bakery/apps"))).toBe(false);
    expect(existsSync(join(root, "bakery/docker-compose.yml"))).toBe(false);
    expect(JSON.parse(readFileSync(join(root, "bakery/mvpb.json"), "utf8")).services).toBeUndefined();
    expect(provider.protectedRepos.get("alice/bakery")).toEqual(["checks"]);
  });

  test("static website with separate repos is refused", async () => {
    put(root, `${DRAFT}/requirement.md`, "Build a static website for my bakery.");
    for (const [k, v] of [["platform", "github"], ["name", "bakery"], ["owner", "alice"], ["repoMode", "create-new"], ["layout", "separate"]] as const) {
      await run("setup", "answer", k, v);
    }
    lines = [];
    process.exitCode = undefined;
    await run("setup", "answer", "stack", "react-static");
    expect(all()).toContain("lives in one repo");
    expect(process.exitCode).toBeDefined();
    process.exitCode = undefined;
    await run("setup", "defaults");
    expect(loadState(root).setup["stack"]).toBe("react-node-postgres");
  });

  test("when the plan cannot protect main, setup says so loudly and records it", async () => {
    provider = new FakeProvider({ protectionUnavailableForPrivate: true });
    await run("setup", "defaults");
    await run("setup", "apply");
    expect(all()).toContain("WARNING: main in team-task-tracker is NOT protected");
    expect(all()).toContain("paid plan");
    expect(loadState(root).setup["protection"]).toMatchObject({ main: { protected: false, method: "none" } });
    expect(loadState(root).step).toBe("design"); // not a blocker: the user is told and decides
  });

  test("a crash after scaffolding does not scaffold, push or protect twice", async () => {
    await run("setup", "defaults");
    await run("setup", "apply");
    const state = loadState(root);
    const { saveState } = await import("@mvpb/core");
    saveState(root, { ...state, step: "setup", setup: { ...state.setup, openspecDir: undefined } });
    lines = [];
    await run("setup", "apply");
    expect(pushCalls).toHaveLength(1);
    const log = readFileSync(join(root, ".mvpb/actions.jsonl"), "utf8").trim().split("\n");
    expect(log.filter((l) => l.includes("scaffold-main"))).toHaveLength(1);
  });

  test("the token never appears in output, remotes or the git config of a clone", async () => {
    await run("setup", "defaults");
    await run("setup", "apply");
    expect(all()).not.toContain(TOKEN);
    expect(readFileSync(join(root, "team-task-tracker/.git/config"), "utf8")).not.toContain(TOKEN);
    expect(cloneCalls.every((c) => !c.join(" ").includes(TOKEN))).toBe(true);
  });
});
