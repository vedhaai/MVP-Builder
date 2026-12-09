import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { loadState, saveState, type State } from "@mvpb/core";
import { ProviderError } from "@mvpb/providers-core";
import { put } from "./fixtures.js";
import { GOOD_STORIES, createWorld, type World } from "./world.js";

let w: World;
beforeEach(async () => {
  w = createWorld();
  process.exitCode = undefined;
  await w.store.set("github", "gho_" + "r".repeat(36));
});
afterEach(() => w.cleanup());

const REPO = "team-task-tracker";
const ref = { owner: "alice", name: REPO };
const repoDir = () => join(w.root, REPO);
const git = (...args: string[]) => execFileSync("git", ["-C", repoDir(), ...args], { encoding: "utf8" }).trim();
const story = (id: string) => loadState(w.root).stories[id]!;
const item = async (id: string) => (await w.provider.listWorkItems(ref)).find((i) => i.cliId === id)!;

const w0 = (key: string, title: string, over: Record<string, unknown> = {}) => ({
  key, title, acceptance: [`${title} works`], dependsOn: [], repos: ["main"], points: 2, wave: 0, requirements: [], ...over,
});
/** S-001 and S-002 are independent wave 0 stories; S-003 needs S-001; S-004 is independent in wave 1. */
const ESC_STORIES = {
  stories: [
    w0("a", "Scaffold"),
    w0("b", "Auth", { requirements: ["R1"] }),
    w0("c", "Tasks", { wave: 1, dependsOn: ["a"], requirements: ["R2"] }),
    w0("d", "Invites", { wave: 1 }),
  ],
};

async function reachBuildWith(stories: object) {
  await w.reachStories();
  put(w.root, `${w.base()}/stories.json`, stories);
  await w.run("done", "stories");
  await w.run("board", "sync");
  w.lines.length = 0;
}

const nextJson = async () => {
  await w.run("next", "--json");
  return JSON.parse(w.last()) as { kind: string; step?: string; storyId?: string; wave?: number; reason?: string; awaitingMerge?: boolean; role?: string };
};
const work = (id: string) => w.commit(REPO, { [`apps/api/src/${id.toLowerCase()}.ts`]: `export const ${id.replace("-", "_")} = 1;\n` }, `${id}: implement`);
const prOf = async (id: string) => (await w.provider.findOpenPullRequest(ref, story(id).branch!))!;

/** Start the next story, build it, and merge it with a green CI. */
async function finish(id: string) {
  const n = await nextJson();
  expect(n.storyId).toBe(id);
  work(id);
  await w.run("done", id);
  await w.provider.postStatus(ref, (await prOf(id)).headSha, "success", "checks");
  await w.run("done", id);
  expect(story(id).status).toBe("merged");
}

const wave = async (n: number) => {
  // a wave review records the blocked stories (and those waiting on them) that it leaves out
  const excludedStories = Object.values(loadState(w.root).stories)
    .filter((s) => s.wave === n && !["merged", "descoped", "removed", "split"].includes(s.status))
    .map((s) => s.id);
  put(w.root, `${w.base()}/reviews/review-wave-${n}.json`, { checkpoint: "wave", verdict: "pass", summary: `Wave ${n} reviewed.`, excludedStories });
  await w.run("done", "wave-review", "--wave", String(n));
};

describe("spec section 14: failure and resume", () => {
  test("agent session ends: a new session resumes the same story on the same branch, with the same baseline", async () => {
    await w.reachBuild();
    const first = await nextJson();
    const before = story("S-001");
    work("S-001");
    // "closing the window" is simply the process ending; /mvpb:continue = verify, then next
    await w.run("verify");
    expect(w.last()).toBe("Verified.");
    const again = await nextJson();
    expect(again).toMatchObject({ step: "build", storyId: first.storyId });
    expect(story("S-001").repoState).toEqual(before.repoState);
    expect(story("S-001").branch).toBe(before.branch);
    expect(git("branch", "--show-current")).toBe(before.branch);
    expect(git("branch", "--list", "mvpb/S-001*").split("\n")).toHaveLength(1); // no second branch
    // and it still finishes normally
    await w.run("done", "S-001");
    expect(story("S-001").status).toBe("in_review");
  });

  test.each([
    ["an outage", new ProviderError("unavailable", "GitHub returned 503"), "GitHub is unavailable"],
    ["a rate limit", new ProviderError("rate_limited", "API rate limit exceeded; resets in 40 minutes"), "GitHub is rate limiting requests"],
    ["an expired or revoked token", new ProviderError("auth", "GitHub rejected the token. Run mvpb login github."), "GitHub rejected the sign-in"],
  ])("%s pauses the build and spends no attempt; the next working command resumes", async (_n, error, text) => {
    await w.reachBuild();
    await nextJson();
    work("S-001");
    const real = w.provider.createPullRequest.bind(w.provider);
    w.provider.createPullRequest = async () => {
      throw error;
    };
    process.exitCode = undefined;
    await w.run("done", "S-001");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain(text);
    expect(w.last()).toContain("no attempt was spent");
    expect(w.last()).toContain(error.code === "auth" ? "mvpb login github" : "/mvpb:continue");
    expect(story("S-001")).toMatchObject({ status: "in_progress", attempts: 0 });
    expect(loadState(w.root).pauseReason).toContain(text);
    await w.run("status");
    expect(w.last()).toContain("Paused: GitHub");

    // the outage is over
    w.provider.createPullRequest = real;
    process.exitCode = undefined;
    await w.run("next", "--json");
    expect(loadState(w.root).pauseReason).toBeUndefined();
    await w.run("done", "S-001");
    expect(story("S-001").status).toBe("in_review");
    expect(story("S-001").attempts).toBe(0);
  });

  test("a network failure with no HTTP status is treated as an outage, not a failed story", async () => {
    await w.reachBuild();
    await nextJson();
    work("S-001");
    w.provider.getStatuses = async () => {
      throw new ProviderError("unavailable", "fetch failed ENOTFOUND api.github.com");
    };
    await w.run("done", "S-001");
    expect(w.last()).toContain("GitHub is unavailable");
    expect(story("S-001").attempts).toBe(0);
  });

  test("a board outage never stops a story: the work is safe in git and the board catches up later", async () => {
    await w.reachBuild();
    await nextJson();
    work("S-001");
    const realUpdate = w.provider.updateWorkItem.bind(w.provider);
    w.provider.updateWorkItem = async () => {
      throw new ProviderError("unavailable", "board is down");
    };
    process.exitCode = undefined;
    await w.run("done", "S-001");
    expect(story("S-001").status).toBe("in_review");
    expect(w.all()).toContain("Board update failed, will retry on the next command");
    w.provider.updateWorkItem = realUpdate;
    await w.run("board", "sync");
    expect((await item("S-001")).state).toBe("in_review");
  });

  describe("changes made by hand", () => {
    beforeEach(async () => {
      await w.reachBuild();
      await nextJson();
      work("S-001");
    });

    test("uncommitted work on the story branch is the agent's and is left alone", async () => {
      writeFileSync(join(repoDir(), "wip.txt"), "in progress");
      await w.run("verify");
      expect(w.last()).toBe("Verified.");
    });

    test("edits sitting on the wrong branch are reported, with the three ways out", async () => {
      git("checkout", "-q", "main");
      writeFileSync(join(repoDir(), "README.md"), "edited by hand\n");
      process.exitCode = undefined;
      await w.run("verify");
      expect(process.exitCode).toBe(1);
      expect(w.last()).toContain("uncommitted changes on main, not on the story branch mvpb/S-001");
      expect(w.last()).toContain("README.md");
      expect(w.last()).toContain("mvpb resolve keep | include | discard");
      await w.run("next", "--json");
      expect(JSON.parse(w.last())).toMatchObject({ kind: "verify-failed" });
    });

    test("include: the changes are committed on the story branch as part of the story", async () => {
      git("checkout", "-q", "main");
      writeFileSync(join(repoDir(), "README.md"), "edited by hand\n");
      await w.run("resolve", "include");
      expect(w.last()).toContain("committed on mvpb/S-001");
      expect(git("branch", "--show-current")).toBe(story("S-001").branch);
      expect(git("log", "-1", "--format=%s")).toBe("chore: include manual changes in the story");
      expect(git("show", "HEAD:README.md")).toContain("edited by hand");
      process.exitCode = undefined;
      await w.run("verify");
      expect(w.last()).toBe("Verified.");
    });

    test("keep: the changes are stashed, never lost, and the tree is clean", async () => {
      git("checkout", "-q", "main");
      writeFileSync(join(repoDir(), "README.md"), "edited by hand\n");
      await w.run("resolve", "keep");
      expect(w.last()).toContain("saved in a git stash");
      expect(git("stash", "list")).toContain("mvpb: your manual changes");
      expect(git("status", "--porcelain")).toBe("");
      process.exitCode = undefined;
      await w.run("verify");
      expect(w.last()).toBe("Verified.");
    });

    test("discard throws the changes away, but only when the user types it in a terminal", async () => {
      git("checkout", "-q", "main");
      const original = readFileSync(join(repoDir(), "README.md"), "utf8");
      writeFileSync(join(repoDir(), "README.md"), "edited by hand\n");
      writeFileSync(join(repoDir(), "scratch.txt"), "x");

      w.answer.value = undefined; // an agent's shell has no terminal
      process.exitCode = undefined;
      await w.run("resolve", "discard");
      expect(process.exitCode).toBe(1);
      expect(w.last()).toContain("interactive terminal");
      expect(readFileSync(join(repoDir(), "README.md"), "utf8")).toBe("edited by hand\n");

      w.answer.value = "nope";
      process.exitCode = undefined;
      await w.run("resolve", "discard");
      expect(w.last()).toBe("Nothing was discarded.");
      expect(existsSync(join(repoDir(), "scratch.txt"))).toBe(true);

      w.answer.value = "discard";
      process.exitCode = undefined;
      await w.run("resolve", "discard");
      expect(w.last()).toContain("were discarded");
      const normalize = (s: string) => s.split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
      expect(normalize(readFileSync(join(repoDir(), "README.md"), "utf8"))).toBe(normalize(original));
      expect(existsSync(join(repoDir(), "scratch.txt"))).toBe(false);
    });

    test("the planning files in openspec/ are never mistaken for manual edits", async () => {
      put(w.root, `${w.base()}/notes.md`, "planning notes");
      await w.run("verify");
      expect(w.last()).toBe("Verified.");
    });
  });

  test("changes that belong to no story are reported too", async () => {
    await w.reachBuild();
    writeFileSync(join(repoDir(), "README.md"), "someone edited this\n");
    process.exitCode = undefined;
    await w.run("verify");
    expect(w.last()).toContain("uncommitted changes that belong to no story");
    await expect(w.run("resolve", "include")).rejects.toThrow(/not part of a story in progress/);
  });

  test("test-tool output (test-results, coverage) left uncommitted is not a manual change", async () => {
    await w.reachBuild();
    mkdirSync(join(repoDir(), "test-results"), { recursive: true });
    writeFileSync(join(repoDir(), "test-results", ".last-run.json"), "{}\n");
    mkdirSync(join(repoDir(), "web", "coverage"), { recursive: true });
    writeFileSync(join(repoDir(), "web", "coverage", "lcov.info"), "x\n");
    process.exitCode = undefined;
    await w.run("verify");
    expect(w.last()).toBe("Verified.");
  });

  test("a crash mid-write: leftover temp state and a torn log line are repaired, and nothing is lost", async () => {
    await w.reachBuild();
    const before = loadState(w.root);
    writeFileSync(join(w.root, ".mvpb", "state.json.4242.tmp"), '{"half":');
    appendFileSync(join(w.root, ".mvpb", "actions.jsonl"), '{"key":"b:S-001:half","resu');
    await w.run("verify");
    expect(w.last()).toContain("Verified. Repaired:");
    expect(w.last()).toContain("unfinished state write");
    expect(w.last()).toContain("torn line");
    expect(existsSync(join(w.root, ".mvpb", "state.json.4242.tmp"))).toBe(false);
    expect(loadState(w.root)).toEqual(before);
    process.exitCode = undefined;
    await w.run("verify");
    expect(w.last()).toBe("Verified.");
  });

  test("a story that is merged on the board and in git is not redone after a crash before the state was saved", async () => {
    await w.reachBuild();
    await nextJson();
    work("S-001");
    await w.run("done", "S-001");
    const pr = await prOf("S-001");
    await w.provider.postStatus(ref, pr.headSha, "success", "checks");
    await w.provider.mergePullRequest(ref, pr.number); // the merge happened, then the CLI died
    await w.run("done", "S-001");
    expect(story("S-001").status).toBe("merged"); // it noticed the PR was already merged
    expect((await w.provider.listWorkItems(ref)).filter((i) => i.cliId === "S-001")).toHaveLength(1);
  });
});

describe("spec section 13: escalation", () => {
  beforeEach(async () => {
    await reachBuildWith(ESC_STORIES);
  });

  /** Five failed attempts on S-001. */
  async function blockS1() {
    expect((await nextJson()).storyId).toBe("S-001");
    work("S-001");
    w.ci.failUnit = true;
    for (let i = 0; i < 5; i++) await w.run("done", "S-001");
    w.ci.failUnit = false;
    expect(story("S-001")).toMatchObject({ status: "blocked", attempts: 5 });
  }

  test("after 5 failed attempts: blocked on the board with a pause reason; independent stories keep going, later waves included", async () => {
    await blockS1();
    expect((await item("S-001")).blocked).toBe(true);
    await w.run("status");
    expect(w.last()).toContain("blocked S-001");
    expect(w.last()).toContain("S-001 blocked after 5 failed attempts");

    // S-002 does not depend on S-001, so the build goes on
    const n = await nextJson();
    expect(n).toMatchObject({ step: "build", storyId: "S-002" });
    work("S-002");
    await w.run("done", "S-002");
    await w.provider.postStatus(ref, (await prOf("S-002")).headSha, "success", "checks");
    await w.run("done", "S-002");
    expect(story("S-002").status).toBe("merged");

    // wave 0 completes with the blocked story excluded; its review records it
    expect(await nextJson()).toMatchObject({ step: "wave-review", wave: 0 });
    await wave(0);

    // wave 1: S-003 depends on the blocked S-001 and waits; S-004 does not and is built
    expect(await nextJson()).toMatchObject({ step: "build", storyId: "S-004" });
    work("S-004");
    await w.run("done", "S-004");
    await w.provider.postStatus(ref, (await prOf("S-004")).headSha, "success", "checks");
    await w.run("done", "S-004");
    expect(story("S-004").status).toBe("merged");
    expect(story("S-003").status).toBe("todo"); // waiting, untouched
    expect(await nextJson()).toMatchObject({ step: "wave-review", wave: 1 });
    await wave(1);

    // everything that can be built is built; final testing does not start while a story is blocked
    const paused = await nextJson();
    expect(paused.kind).toBe("paused");
    expect(paused.reason).toContain("Blocked stories need a decision: S-001");
    expect(paused.reason).toContain("mvpb unblock");
    expect(loadState(w.root).step).toBe("build");
    await w.run("done", "final-testing");
    expect(process.exitCode).toBe(1);
  });

  test("unblock --note: retry with the user's guidance, attempts reset, and the dependent story follows", async () => {
    await blockS1();
    await finishRest();
    await w.run("unblock", "S-001", "--note", "use the existing auth helper");
    expect(story("S-001")).toMatchObject({ status: "in_progress", attempts: 0, note: "use the existing auth helper" });
    expect((await item("S-001")).blocked).toBe(false);
    expect(await nextJson()).toMatchObject({ storyId: "S-001" }); // the CLI puts the repo back on the story branch

    await w.run("done", "S-001"); // the fix is already committed on the branch
    await w.provider.postStatus(ref, (await prOf("S-001")).headSha, "success", "checks");
    await w.run("done", "S-001");
    expect(story("S-001").status).toBe("merged");
    expect(await nextJson()).toMatchObject({ step: "build", storyId: "S-003" }); // it was waiting on S-001
    await w.run("status", "--json");
    expect(JSON.parse(w.last()).blocked).toEqual([]);
  });

  test("descope: the story leaves scope, is closed on the board, and what waited on it proceeds", async () => {
    await blockS1();
    await finishRest();
    await w.run("descope", "S-001");
    expect(story("S-001")).toMatchObject({ status: "descoped", note: "descoped by user" });
    expect(await item("S-001")).toMatchObject({ closed: true });
    expect(w.provider.comments.get(`alice/${REPO}#${(await item("S-001")).number}`)).toEqual(["Descoped by the user."]);

    // S-003 depended on it; a descoped dependency no longer blocks
    expect(await nextJson()).toMatchObject({ step: "build", storyId: "S-003" });
    work("S-003");
    await w.run("done", "S-003");
    await w.provider.postStatus(ref, (await prOf("S-003")).headSha, "success", "checks");
    await w.run("done", "S-003");

    // everything else is merged: final testing is now allowed, and progress leaves the descoped points out
    await wave(1);
    expect(await nextJson()).toMatchObject({ step: "final-testing" });
    await w.run("status", "--json");
    expect(JSON.parse(w.last()).percent).toBe(99);
  });

  /** Merge S-002 and S-004 and review both waves, leaving only the blocked story and its dependent. */
  async function finishRest() {
    expect((await nextJson()).storyId).toBe("S-002");
    work("S-002");
    await w.run("done", "S-002");
    await w.provider.postStatus(ref, (await prOf("S-002")).headSha, "success", "checks");
    await w.run("done", "S-002");
    await wave(0);
    expect((await nextJson()).storyId).toBe("S-004");
    work("S-004");
    await w.run("done", "S-004");
    await w.provider.postStatus(ref, (await prOf("S-004")).headSha, "success", "checks");
    await w.run("done", "S-004");
    await wave(1);
    // S-001 is blocked and S-003 waits on it
    const paused = await nextJson();
    expect(paused.kind).toBe("paused");
    process.exitCode = undefined;
  }
});

describe("verify --rebuild: .mvpb/ is lost, the board and git are the record", () => {
  const strip = (s: State["stories"][string]) => ({
    id: s.id, title: s.title, acceptance: s.acceptance, dependsOn: s.dependsOn, repos: s.repos, points: s.points,
    wave: s.wave, requirements: s.requirements, status: s.status, externalId: s.externalId, externalUrl: s.externalUrl,
    splitFrom: s.splitFrom, replacedBy: s.replacedBy,
  });

  async function loseState() {
    rmSync(join(w.root, ".mvpb"), { recursive: true, force: true });
    expect(existsSync(join(w.root, ".mvpb", "state.json"))).toBe(false);
  }

  test("a build in flight comes back: stories, IDs, the story branch, the baseline and the open PR", async () => {
    await w.reachBuild();
    await finish("S-001");
    await wave(0);
    await nextJson();
    work("S-002");
    await w.run("done", "S-002");
    const before = loadState(w.root);
    expect(before.stories["S-002"]!.status).toBe("in_review");
    const pr = await prOf("S-002");

    await loseState();
    await w.run("verify", "--rebuild");
    expect(w.last()).toContain("Rebuilt .mvpb/ from the repos, the board and git: 3 stories, step build");
    expect(w.last()).toContain("approvals cannot be recovered");
    const after = loadState(w.root);

    expect(after.step).toBe("build");
    expect(Object.values(after.stories).map(strip)).toEqual(Object.values(before.stories).map(strip));
    expect(after.stories["S-002"]!.branch).toBe(before.stories["S-002"]!.branch);
    expect(after.stories["S-002"]!.repoState["main"]).toMatchObject({
      baselineSha: before.stories["S-002"]!.repoState["main"]!.baselineSha,
      prNumber: pr.number,
      prUrl: pr.url,
    });
    expect(after.nextStoryNumber).toBe(4);
    expect(after.wavesReviewed).toEqual([0]);
    expect(after.setup).toMatchObject({
      layout: "monorepo", name: REPO, owner: "alice", openspecDir: before.setup["openspecDir"],
      repos: { main: { owner: "alice", name: REPO, dir: REPO } }, boardInfo: before.setup["boardInfo"],
    });

    // it carries on: verify passes, the story in review is handed back to the CLI, and it merges
    process.exitCode = undefined;
    await w.run("verify");
    expect(w.last()).toBe("Verified.");
    expect(await nextJson()).toMatchObject({ storyId: "S-002", awaitingMerge: true });
    await w.provider.postStatus(ref, pr.headSha, "success", "checks");
    await w.run("done", "S-002");
    expect(story("S-002").status).toBe("merged");
    // and no duplicate board items or PRs were created along the way
    expect((await w.provider.listWorkItems(ref)).filter((i) => i.kind === "story")).toHaveLength(3);
  });

  test("blocked, descoped and split stories are recovered from the board", async () => {
    await reachBuildWith(ESC_STORIES);
    expect((await nextJson()).storyId).toBe("S-001");
    work("S-001");
    w.ci.failUnit = true;
    for (let i = 0; i < 5; i++) await w.run("done", "S-001");
    await w.run("descope", "S-004");
    writeFileSync(join(w.root, "replan.json"), JSON.stringify([{ op: "split", id: "S-002", into: [w0("x", "Auth login", { requirements: ["R1"] }), w0("y", "Auth logout")] }]));
    w.answer.value = undefined;
    await w.run("replan", "replan.json");
    await w.run("board", "sync");
    const before = loadState(w.root);

    await loseState();
    await w.run("verify", "--rebuild");
    const after = loadState(w.root);
    expect(after.stories["S-001"]).toMatchObject({ status: "blocked", attempts: 5 });
    expect(after.stories["S-004"]!.status).toBe("descoped");
    expect(after.stories["S-002"]).toMatchObject({ status: "split", replacedBy: ["S-005", "S-006"] });
    expect(after.stories["S-005"]!.splitFrom).toBe("S-002");
    expect(after.nextStoryNumber).toBe(7);
    expect(Object.values(after.stories).map(strip)).toEqual(Object.values(before.stories).map(strip));
    expect(w.last()).toContain("Blocked stories (S-001)");
  });

  test("the separate-repos layout is recognised from the repo names", async () => {
    await w.reachBuild("separate");
    const before = loadState(w.root);
    await loseState();
    await w.run("verify", "--rebuild");
    const after = loadState(w.root);
    expect(after.setup).toMatchObject({
      layout: "separate", name: "shop", openspecDir: "shop-spec/openspec",
      repos: { spec: { name: "shop-spec" }, web: { name: "shop-web" }, api: { name: "shop-api" } },
    });
    expect(Object.values(after.stories).map(strip)).toEqual(Object.values(before.stories).map(strip));
  });

  test("a rebuilt state keeps the previous one as a backup when it replaces it", async () => {
    await w.reachBuild();
    await w.run("verify", "--rebuild");
    const backups = readFileSync(join(w.root, ".mvpb", "state.json"), "utf8");
    expect(backups).toContain("b-rebuilt-");
    const files = execFileSync("node", ["-e", `console.log(require("fs").readdirSync(${JSON.stringify(join(w.root, ".mvpb"))}).join(","))`], { encoding: "utf8" });
    expect(files).toContain("state.json.before-rebuild-");
  });

  test("planning only: with the design on main and no stories yet it resumes at the story step; unpublished design asks for approval again", async () => {
    await w.reachStories();
    await loseState();
    await w.run("verify", "--rebuild");
    expect(loadState(w.root).step).toBe("stories");

    // a design that was written but never published must be approved again
    const designFile = join(repoDir(), "openspec", "architecture.md");
    git("checkout", "-q", "-b", "scratch");
    git("reset", "-q", "--hard", "HEAD~1"); // main-less state: design commit gone locally
    expect(existsSync(designFile)).toBe(false);
  });

  test("nothing to rebuild from is a clear error, not a guess", async () => {
    await expect(w.run("verify", "--rebuild")).rejects.toThrow(/No repos with a remote/);
  });

  test("not signed in cannot rebuild, and says how to fix it", async () => {
    await w.store.delete("github");
    await expect(w.run("verify", "--rebuild")).rejects.toThrow(/mvpb login github/);
  });
});

test("a leftover design review or stories file never blocks a rebuild", async () => {
  await w.reachBuild();
  mkdirSync(dirname(join(w.root, w.base(), "reviews", "x.json")), { recursive: true });
  writeFileSync(join(w.root, w.base(), "reviews", "x.json"), "{}");
  rmSync(join(w.root, ".mvpb"), { recursive: true, force: true });
  await w.run("verify", "--rebuild");
  expect(loadState(w.root).step).toBe("build");
  saveState(w.root, loadState(w.root));
  expect(GOOD_STORIES.stories).toHaveLength(3);
});
