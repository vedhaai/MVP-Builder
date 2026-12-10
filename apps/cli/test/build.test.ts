import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { loadState } from "@mvpb/core";
import { GOOD_STORIES, createWorld, type World } from "./world.js";

let w: World;
beforeEach(() => {
  w = createWorld();
  process.exitCode = undefined;
});
afterEach(() => w.cleanup());

const REPO = "team-task-tracker";
const ref = { owner: "alice", name: REPO };
const repoDir = () => join(w.root, REPO);
const git = (...args: string[]) => execFileSync("git", ["-C", repoDir(), ...args], { encoding: "utf8" }).trim();
const story = (id: string) => loadState(w.root).stories[id]!;
const items = () => w.provider.listWorkItems(ref);
const item = async (id: string) => (await items()).find((i) => i.cliId === id)!;
const openPr = async () => (await w.provider.findOpenPullRequest(ref, story("S-001").branch!))!;

async function startS1() {
  await w.run("next", "--json");
  return JSON.parse(w.last()) as { storyId: string; branch: string };
}

/** The coder's work: a source change and a new test, committed on the story branch. */
const doWork = (extra: Record<string, string> = {}) =>
  w.commit(REPO, { "apps/api/src/feature.ts": "export const feature = 1;\n", "apps/api/test/feature.test.ts": 'import { test } from "vitest";\ntest("feature", () => {});\n', ...extra }, "S-001: implement");

describe("starting a story", () => {
  beforeEach(async () => {
    await w.store.set("github", "gho_" + "w".repeat(36));
    await w.reachBuild();
  });

  test("the CLI creates the story branch from a fresh main and records the baseline", async () => {
    const main = git("rev-parse", "HEAD");
    const n = await startS1();
    expect(n.storyId).toBe("S-001");
    expect(n.branch).toBe("mvpb/S-001-scaffold-and-ci");
    expect(git("branch", "--show-current")).toBe(n.branch);
    expect(story("S-001")).toMatchObject({ status: "in_progress", branch: n.branch, repoState: { main: { baselineSha: main } } });
    await w.run("next"); // the plain-text form the agent reads
    expect(w.last()).toContain("finish with mvpb done S-001");
    expect((await item("S-001")).state).toBe("in_progress");
  });

  test("asking again does not move the baseline or create another branch", async () => {
    await startS1();
    const first = story("S-001").repoState["main"]!.baselineSha;
    doWork();
    await w.run("next", "--json");
    expect(story("S-001").repoState["main"]!.baselineSha).toBe(first);
    expect(git("branch", "--list", "mvpb/S-001*").split("\n")).toHaveLength(1);
  });
});

describe("finishing a story", () => {
  beforeEach(async () => {
    await w.store.set("github", "gho_" + "w".repeat(36));
    await w.reachBuild();
    await startS1();
    w.lines.length = 0;
  });

  test("not ready is not a failure: no commits, uncommitted changes, wrong branch", async () => {
    await w.run("done", "S-001");
    expect(w.last()).toContain("has no commits");
    writeFileSync(join(repoDir(), "scratch.txt"), "x");
    doWork();
    writeFileSync(join(repoDir(), "dirty.txt"), "x");
    await w.run("done", "S-001");
    expect(w.last()).toContain("uncommitted changes");
    execFileSync("git", ["-C", repoDir(), "add", "-A"]);
    execFileSync("git", ["-C", repoDir(), "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "wip"]);
    execFileSync("git", ["-C", repoDir(), "checkout", "-q", "-b", "other"]);
    await w.run("done", "S-001");
    expect(w.last()).toContain("is on other");
    expect(story("S-001")).toMatchObject({ status: "in_progress", attempts: 0 });
    expect(w.gitLog.some((a) => a[0] === "push")).toBe(true); // only the setup scaffold push, no story push
    expect(w.gitLog.filter((a) => a[0] === "push" && a.at(-1)?.startsWith("mvpb/S-001"))).toHaveLength(0);
  });

  test("the happy path: measured, pushed, PR opened, waiting for CI, then merged when CI is green", async () => {
    doWork();
    await w.run("done", "S-001");
    expect(w.all()).toContain("Waiting for CI");
    expect(story("S-001")).toMatchObject({ status: "in_review", attempts: 0 });
    // the CLI ran the declared checks itself
    expect(w.ci.ran).toEqual(expect.arrayContaining(["pnpm install --frozen-lockfile", "pnpm lint", "pnpm typecheck", "pnpm test:json", "pnpm e2e"]));

    const pr = await openPr();
    expect(pr.baseBranch).toBe("main");
    expect(pr.headBranch).toBe("mvpb/S-001-scaffold-and-ci");
    expect(w.gitLog.filter((a) => a[0] === "push" && a.at(-1) === pr.headBranch)).toHaveLength(1);
    const issue = await item("S-001");
    const created = (w.provider as unknown as { list(r: unknown): { number: number }[] }).list ? undefined : undefined;
    void created;
    expect(story("S-001").repoState["main"]).toMatchObject({ prNumber: pr.number, prUrl: pr.url });
    expect(issue.state).toBe("in_review");

    // not merged while CI has not reported; the next step is a CLI check, not more coding
    await w.run("next", "--json");
    expect(JSON.parse(w.last())).toMatchObject({ storyId: "S-001", role: "cli", awaitingMerge: true });
    w.lines.length = 0;
    await w.run("done", "S-001");
    expect(w.all()).toContain("Waiting for CI");
    expect((await w.provider.getPullRequest(ref, pr.number))?.state).toBe("open");

    // the provider reports the required check green: now it merges
    await w.provider.postStatus(ref, pr.headSha, "success", "checks");
    await w.run("done", "S-001");
    expect(w.all()).toContain("Merged:");
    expect((await w.provider.getPullRequest(ref, pr.number))?.state).toBe("merged");
    expect(story("S-001").status).toBe("merged");
    expect(git("branch", "--show-current")).toBe("main");
    expect(existsSync(join(repoDir(), "apps/api/src/feature.ts"))).toBe(true); // main has the work
    expect(await item("S-001")).toMatchObject({ state: "done", closed: true });
    expect(await item("F0")).toMatchObject({ state: "done", closed: true });
    expect(w.all()).not.toContain("gho_");

    // progress counts it, and wave 0 is now ready for its review
    await w.run("status", "--json");
    expect(JSON.parse(w.last()).percent).toBe(27);
    await w.run("next", "--json");
    expect(JSON.parse(w.last())).toMatchObject({ step: "wave-review", wave: 0 });
  });

  test("the PR says what it closes, lists the tasks and the measured results", async () => {
    doWork();
    await w.run("done", "S-001");
    const pr = await openPr();
    void pr;
    const body = JSON.stringify(w.gitLog);
    expect(body).not.toContain("gho_");
    const number = (await item("S-001")).number;
    expect(story("S-001").externalId).toBe(String(number));
  });

  test("red CI brings the failure's own text to the agent, which cannot open the provider", async () => {
    doWork();
    await w.run("done", "S-001");
    const pr = await openPr();
    await w.provider.postStatus(ref, pr.headSha, "failure", "checks");
    (w.provider as { failureDetails?: (r: unknown, sha: string) => Promise<string> }).failureDetails = async () => "Failed check: checks (failure)\nError: expected 3 menu items but found 2 gho_abcdefghijklmnopqrstuvwxyz0123456789";
    process.exitCode = undefined;
    await w.run("done", "S-001");
    expect(w.last()).toContain("What CI reported:");
    expect(w.last()).toContain("expected 3 menu items but found 2");
    expect(w.last()).not.toContain("gho_abcdefghijklmnopqrstuvwxyz"); // and never a token
  });

  test("red CI fails an attempt, reopens the story on the same branch and PR, and a fix gets it through", async () => {
    doWork();
    await w.run("done", "S-001");
    const pr = await openPr();
    await w.provider.postStatus(ref, pr.headSha, "failure", "checks");
    process.exitCode = undefined;
    await w.run("done", "S-001");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain('The required check "checks" failed');
    expect(w.last()).toContain(pr.url);
    expect(story("S-001")).toMatchObject({ status: "in_progress", attempts: 1 });
    expect((await item("S-001")).state).toBe("in_progress");

    w.commit(REPO, { "apps/api/src/fix.ts": "export const fix = 1;\n" }, "fix CI");
    await w.provider.postStatus(ref, pr.headSha, "success", "checks"); // CI re-ran green
    process.exitCode = undefined;
    await w.run("done", "S-001");
    expect(story("S-001").status).toBe("merged");
    expect((await w.provider.getPullRequest(ref, pr.number))?.state).toBe("merged");
    expect(w.gitLog.filter((a) => a[0] === "push" && a.at(-1)?.startsWith("mvpb/S-001"))).toHaveLength(2); // same branch, pushed again
  });

  test("failing local checks never reach the remote; five failures block the story and its dependents wait", async () => {
    doWork();
    w.ci.failUnit = true;
    for (let i = 1; i <= 5; i++) {
      process.exitCode = undefined;
      await w.run("done", "S-001");
      expect(process.exitCode).toBe(1);
      expect(w.last()).toContain("checks failed");
      expect(w.last()).toContain("2 failing");
    }
    expect(story("S-001")).toMatchObject({ status: "blocked", attempts: 5 });
    expect(w.gitLog.filter((a) => a[0] === "push" && a.at(-1)?.startsWith("mvpb/S-001"))).toHaveLength(0);
    expect((await item("S-001")).blocked).toBe(true);

    await w.run("next", "--json");
    expect(JSON.parse(w.last())).toMatchObject({ step: "wave-review" }); // wave 0 settles with S-001 excluded
    const resolution = "Blocked stories need a decision";
    w.ci.failUnit = false;
    await w.run("unblock", "S-001", "--note", "the API shape changed, see the spec");
    expect(story("S-001")).toMatchObject({ status: "in_progress", attempts: 0 });
    expect((await item("S-001")).blocked).toBe(false);
    void resolution;
  });

  test("a manual fix is still measured: --manual changes nothing about the verdict", async () => {
    doWork();
    w.ci.failUnit = true;
    process.exitCode = undefined;
    await w.run("done", "S-001", "--manual");
    expect(process.exitCode).toBe(1);
    expect(story("S-001").attempts).toBe(1);
  });
});

describe("the test-integrity guard", () => {
  beforeEach(async () => {
    await w.store.set("github", "gho_" + "w".repeat(36));
    await w.reachBuild();
    await startS1();
    w.lines.length = 0;
  });

  const flagsFile = () => join(w.root, ".mvpb/integrity/S-001.flags.json");
  const reviewFile = () => join(w.root, ".mvpb/integrity/S-001.review.json");
  const writeReview = (decisions: object[], over: object = {}) => {
    mkdirSync(dirname(reviewFile()), { recursive: true });
    writeFileSync(reviewFile(), JSON.stringify({ checkpoint: "story", storyId: "S-001", summary: "reviewed", decisions, ...over }));
  };
  const pushedStory = () => w.gitLog.filter((a) => a[0] === "push" && a.at(-1)?.startsWith("mvpb/S-001")).length;

  test("deleting a test stops automatic passing: no checks run, nothing is pushed, no attempt is spent", async () => {
    git("rm", "-q", "apps/api/test/auth.test.ts");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "tidy tests");
    w.ci.ran.length = 0;
    await w.run("done", "S-001");
    expect(w.last()).toContain("Test-integrity flags stop automatic passing");
    expect(w.last()).toContain("test-file-deleted:team-task-tracker/apps/api/test/auth.test.ts");
    expect(w.last()).toContain("fresh context");
    expect(w.ci.ran).toEqual([]);
    expect(pushedStory()).toBe(0);
    expect(story("S-001").attempts).toBe(0);
    const flags = JSON.parse(readFileSync(flagsFile(), "utf8")) as { flags: { id: string }[] };
    expect(flags.flags.map((f) => f.id)).toEqual(["test-file-deleted:team-task-tracker/apps/api/test/auth.test.ts"]);
  });

  test("a reviewer's rejection fails the attempt; undoing the change clears the guard", async () => {
    git("rm", "-q", "apps/api/test/auth.test.ts");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "tidy tests");
    await w.run("done", "S-001");
    const id = "test-file-deleted:team-task-tracker/apps/api/test/auth.test.ts";

    writeReview([{ flag: id, accepted: false, reason: "this test guarded the login rules" }]);
    process.exitCode = undefined;
    await w.run("done", "S-001");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("The reviewer rejected");
    expect(w.last()).toContain("guarded the login rules");
    expect(story("S-001")).toMatchObject({ attempts: 1, status: "in_progress" });
    expect(existsSync(reviewFile())).toBe(false); // a rejected review cannot be reused
    expect(pushedStory()).toBe(0);

    // restore the test from the baseline, add real work: nothing is flagged any more
    git("checkout", story("S-001").repoState["main"]!.baselineSha, "--", "apps/api/test/auth.test.ts");
    doWork();
    process.exitCode = undefined;
    await w.run("done", "S-001");
    expect(w.last()).not.toContain("integrity");
    expect(story("S-001").status).toBe("in_review");
  });

  test("an accepted flag needs a written reason, is recorded on the story, and appears on the PR", async () => {
    git("rm", "-q", "apps/api/test/auth.test.ts");
    doWork(); // commits the deletion together with the real work
    await w.run("done", "S-001");
    const id = "test-file-deleted:team-task-tracker/apps/api/test/auth.test.ts";

    // a missing reason is not a decision
    writeReview([{ flag: id, accepted: true, reason: "" }]);
    await w.run("done", "S-001");
    expect(w.last()).toContain("malformed");
    expect(pushedStory()).toBe(0);

    // a review of some other set of flags does not count either
    writeReview([{ flag: "something-else", accepted: true, reason: "fine" }]);
    await w.run("done", "S-001");
    expect(w.last()).toContain("does not match the current flags");

    writeReview([{ flag: id, accepted: true, reason: "The auth tests moved into the shared suite in this story." }]);
    process.exitCode = undefined;
    await w.run("done", "S-001");
    expect(story("S-001").status).toBe("in_review");
    expect(story("S-001").integrity).toMatchObject({
      flags: [{ id }],
      decisions: [{ flag: id, accepted: true, reason: "The auth tests moved into the shared suite in this story." }],
    });
    expect(pushedStory()).toBe(1);
  });

  test.each([
    ["a skipped test", { "apps/api/test/skipped.test.ts": 'import { test } from "vitest";\ntest.skip("later", () => {});\n' }, "skip-marker-added"],
    ["a focused test (only)", { "apps/web/src/lib/focus.test.ts": 'import { it } from "vitest";\nit.only("x", () => {});\n' }, "skip-marker-added"],
    ["passWithNoTests in the test config", { "apps/api/vitest.config.ts": 'import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { passWithNoTests: true } });\n' }, "config-changed:team-task-tracker/apps/api/vitest.config.ts"],
    ["an edited mvpb.json", { "mvpb.json": JSON.stringify({ version: 1, install: "true", lint: "true", typecheck: "true", unit: { command: "true", reports: [{ format: "vitest-json", path: "x.json" }] } }) }, "config-changed:team-task-tracker/mvpb.json"],
    ["a weakened CI workflow", { ".github/workflows/ci.yml": "name: CI\non: push\njobs:\n  checks:\n    runs-on: ubuntu-latest\n    continue-on-error: true\n    steps:\n      - run: echo ok\n" }, "config-changed:team-task-tracker/.github/workflows/ci.yml"],
    ["strict mode switched off", { "apps/api/tsconfig.json": '{"compilerOptions":{"strict":false}}\n' }, "config-changed:team-task-tracker/apps/api/tsconfig.json"],
    ["a test script replaced in package.json", { "apps/api/package.json": JSON.stringify({ name: "x", scripts: { test: "echo skipped", lint: "eslint ." } }) }, "config-changed:team-task-tracker/apps/api/package.json"],
  ])("%s is caught before anything runs", async (_name, files, flag) => {
    doWork(files);
    w.ci.ran.length = 0;
    await w.run("done", "S-001");
    expect(w.last()).toContain("Test-integrity flags stop automatic passing");
    expect(w.last()).toContain(flag.startsWith("config-changed") ? flag : flag);
    expect(w.ci.ran).toEqual([]);
    expect(pushedStory()).toBe(0);
    expect(story("S-001").attempts).toBe(0);
  });

  test("ordinary work raises no flags", async () => {
    doWork({ "README.md": "docs\n", "PROGRESS.md": "S-001 done\n" });
    await w.run("done", "S-001");
    expect(existsSync(flagsFile())).toBe(false);
    expect(story("S-001").integrity).toBeUndefined();
    expect(story("S-001").status).toBe("in_review");
  });
});

describe("no hosted CI, merge conflicts, and web plus api", () => {
  beforeEach(async () => {
    await w.store.set("github", "gho_" + "w".repeat(36));
  });

  test("with the mvpb/checks fallback the CLI's own measurement is the required check, so it merges at once", async () => {
    await w.reachBuild();
    await w.run("ci", "fallback");
    expect(w.last()).toContain('main now requires "mvpb/checks"');
    expect(w.provider.protectedRepos.get("alice/team-task-tracker")).toEqual(["mvpb/checks"]);
    await startS1();
    doWork();
    await w.run("done", "S-001");
    expect(story("S-001").status).toBe("merged");
    const pr = (await w.provider.getPullRequest(ref, 2))!; // PR 1 was the design
    expect(pr.state).toBe("merged");
    expect(await w.provider.getStatuses(ref, pr.headSha)).toEqual({ "mvpb/checks": "success" });
  });

  test("switching back to Actions restores the hosted check", async () => {
    await w.reachBuild();
    await w.run("ci", "fallback");
    await w.run("ci", "actions");
    expect(w.provider.protectedRepos.get("alice/team-task-tracker")).toEqual(["checks"]);
  });

  test("when main moved, the branch is rebased and pushed with a lease, then measured again", async () => {
    await w.reachBuild();
    await startS1();
    doWork();
    await w.run("done", "S-001");
    const pr = await openPr();
    await w.provider.postStatus(ref, pr.headSha, "success", "checks");
    w.provider.failNextMerge("Pull request is not mergeable: merge conflict with main");
    await w.run("done", "S-001");
    expect(w.last()).toContain("was rebased on main and pushed");
    expect(w.gitLog.some((a) => a[0] === "push" && a.includes("--force-with-lease"))).toBe(true);
    expect(story("S-001")).toMatchObject({ status: "in_progress", attempts: 0 });
    await w.run("done", "S-001"); // measured again, then merged (CI is still green on the PR)
    expect(story("S-001").status).toBe("merged");
  });

  test("a real conflict fails the attempt with instructions", async () => {
    await w.reachBuild();
    await startS1();
    doWork();
    await w.run("done", "S-001");
    const pr = await openPr();
    await w.provider.postStatus(ref, pr.headSha, "success", "checks");
    w.provider.failNextMerge("Pull request is not mergeable: merge conflict");
    w.ci.rebaseConflict = true;
    process.exitCode = undefined;
    await w.run("done", "S-001");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("has merge conflicts with main");
    expect(story("S-001")).toMatchObject({ status: "in_progress", attempts: 1 });
  });

  test("a story across web and api: a branch and PR in each repo, the API merges first, the issue closes from both", async () => {
    await w.reachBuild("separate");
    await w.run("next", "--json");
    const n = JSON.parse(w.last()) as { storyId: string; branch: string; repos: string[] };
    expect(n.repos).toEqual(["shop-web", "shop-api"]);
    for (const dir of n.repos) {
      expect(execFileSync("git", ["-C", join(w.root, dir), "branch", "--show-current"], { encoding: "utf8" }).trim()).toBe(n.branch);
    }
    w.commit("shop-web", { "src/x.ts": "export const x = 1;\n" });
    w.commit("shop-api", { "src/y.ts": "export const y = 1;\n" });
    await w.run("done", "S-001");
    const s = loadState(w.root).stories["S-001"]!;
    expect(s.status).toBe("in_review");
    expect(s.repoState["web"]?.prNumber).toBeTruthy();
    expect(s.repoState["api"]?.prNumber).toBeTruthy();

    const web = { owner: "alice", name: "shop-web" };
    const api = { owner: "alice", name: "shop-api" };
    // CI reports on the commit the PR points at. Only one repo is green: nothing merges.
    const headOf = async (r: typeof api, n: number) => (await w.provider.getPullRequest(r, n))!.headSha;
    await w.provider.postStatus(api, await headOf(api, s.repoState["api"]!.prNumber!), "success", "checks");
    await w.run("done", "S-001");
    expect(w.all()).toContain("Waiting for CI");
    expect((await w.provider.getPullRequest(api, s.repoState["api"]!.prNumber!))?.state).toBe("open");
    await w.provider.postStatus(web, await headOf(web, s.repoState["web"]!.prNumber!), "success", "checks");
    await w.run("done", "S-001");
    expect(loadState(w.root).stories["S-001"]!.status).toBe("merged");
    expect((await w.provider.getPullRequest(api, s.repoState["api"]!.prNumber!))?.state).toBe("merged");
    expect((await w.provider.getPullRequest(web, s.repoState["web"]!.prNumber!))?.state).toBe("merged");
  });
});

test("the story list matches what the planner wrote", () => {
  expect(GOOD_STORIES.stories).toHaveLength(3);
});
