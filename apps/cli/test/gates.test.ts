import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { loadState } from "@mvpb/core";
import { put } from "./fixtures.js";
import { createWorld, type World } from "./world.js";

let w: World;
beforeEach(async () => {
  w = createWorld();
  process.exitCode = undefined;
  await w.store.set("github", "gho_" + "q".repeat(36));
});
afterEach(() => w.cleanup());

const REPO = "team-task-tracker";
const ref = { owner: "alice", name: REPO };
const repoDir = () => join(w.root, REPO);
const state = () => loadState(w.root);
const story = (id: string) => state().stories[id]!;
const item = async (id: string) => (await w.provider.listWorkItems(ref)).find((i) => i.cliId === id)!;

const nextJson = async () => {
  await w.run("next", "--json");
  return JSON.parse(w.last()) as { kind: string; step?: string; storyId?: string; wave?: number; reason?: string; role?: string; description?: string };
};
const work = (id: string, extra: Record<string, string> = {}) =>
  w.commit(REPO, { [`apps/api/src/${id.toLowerCase()}.ts`]: `export const ${id.replace(/\W/g, "_")} = 1;\n`, ...extra }, `${id}: implement`);
const prOf = async (id: string) => (await w.provider.findOpenPullRequest(ref, story(id).branch!))!;

async function build(id: string, extra: Record<string, string> = {}) {
  work(id, extra);
  await w.run("done", id);
  const pr = await prOf(id);
  if (!pr) throw new Error(`${id} has no open PR after done. CLI said:
${w.all().slice(-1800)}`);
  await w.provider.postStatus(ref, pr.headSha, "success", "checks");
  await w.run("done", id);
  expect(story(id).status).toBe("merged");
}
async function finish(id: string) {
  expect((await nextJson()).storyId).toBe(id);
  await build(id);
}

const reviewFile = (n: number) => `${w.base()}/reviews/review-wave-${n}.json`;
const writeWave = (n: number, over: object = {}) =>
  put(w.root, reviewFile(n), { checkpoint: "wave", verdict: "pass", summary: `Wave ${n} reviewed.`, excludedStories: [], ...over });
const wave = async (n: number, over: object = {}) => {
  writeWave(n, over);
  await w.run("done", "wave-review", "--wave", String(n));
};

/** The titles a good final test run reports for the sample product (2 scenarios, 2 roles, 1 page). */
const GOOD_TITLES = [
  "Create a task: a member adds a task and sees it",
  "Invite a member: an admin sends an invite",
  "admin permissions: only an admin can invite",
  "member permissions: a member cannot invite",
  "Board page accessibility: no serious axe violations",
];

describe("wave review", () => {
  beforeEach(async () => {
    await w.reachBuild();
    await finish("S-001");
    w.lines.length = 0;
  });

  test("an invalid review is refused with reasons: no summary, wrong checkpoint", async () => {
    put(w.root, reviewFile(0), { verdict: "pass" });
    await w.run("done", "wave-review", "--wave", "0");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("Invalid output");
    process.exitCode = undefined;
    writeWave(0, { checkpoint: "final" });
    await w.run("done", "wave-review", "--wave", "0");
    expect(w.last()).toContain('expected "wave"');
    expect(state().wavesReviewed).toEqual([]);
  });

  test("a passing review marks the wave reviewed and the next wave starts", async () => {
    await wave(0);
    expect(state().wavesReviewed).toEqual([0]);
    expect((await nextJson()).storyId).toBe("S-002");
  });

  test("the review must record the blocked stories it leaves out", async () => {
    // S-002 blocked, S-003 independent: finish S-003 so wave 1 settles with S-002 excluded
    await wave(0);
    expect((await nextJson()).storyId).toBe("S-002");
    work("S-002");
    w.ci.failUnit = true;
    for (let i = 0; i < 3; i++) await w.run("done", "S-002");
    w.ci.failUnit = false;
    expect(story("S-002").status).toBe("blocked");
    expect((await nextJson()).storyId).toBe("S-003");
    await build("S-003");
    expect((await nextJson()).step).toBe("wave-review");

    process.exitCode = undefined;
    await wave(1, { excludedStories: [] });
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("must list the stories left out of this wave");
    expect(w.last()).toContain("S-002");
    expect(state().wavesReviewed).toEqual([0]);

    process.exitCode = undefined;
    await wave(1, { excludedStories: ["S-002"] });
    expect(state().wavesReviewed).toEqual([0, 1]);
  });

  test("a failing review sends the work back as fix stories on the board, and the wave is reviewed again", async () => {
    w.lines.length = 0;
    await wave(0, {
      verdict: "fail",
      findings: [
        { severity: "major", storyId: "S-001", requirementId: "R1", message: "The design tokens are not applied to the buttons" },
        { severity: "blocker", message: "CI does not run the migrations" },
        { severity: "minor", message: "typo in the README" },
      ],
    });
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("Wave 0 review failed (round 1 of 3)");
    expect(w.last()).toContain("Fix stories were created: S-004, S-005");
    expect(state().wavesReviewed).toEqual([]);
    expect(existsSync(join(w.root, w.base(), "reviews/review-wave-0.round-1.json"))).toBe(true);

    expect(story("S-004")).toMatchObject({ wave: 0, requirements: ["R1"], status: "todo", repos: ["main"] });
    expect(story("S-004").title).toBe("Fix: The design tokens are not applied to the buttons");
    expect(story("S-004").acceptance).toEqual(["The design tokens are not applied to the buttons", "Raised against S-001 (wave 0 review, round 1)"]);
    expect(Object.keys(state().stories)).toHaveLength(5); // the minor finding made no story

    await w.run("board", "sync");
    expect((await item("S-004")).body).toContain("- [ ] The design tokens are not applied to the buttons");

    // the fix stories are built before anything else, then the wave is reviewed again
    process.exitCode = undefined;
    expect((await nextJson()).storyId).toBe("S-004");
    await build("S-004");
    expect((await nextJson()).storyId).toBe("S-005");
    await build("S-005");
    expect(await nextJson()).toMatchObject({ step: "wave-review", wave: 0 });
    await wave(0);
    expect(state().wavesReviewed).toEqual([0]);
  });

  test("three failed rounds pause for the user: retry resets, override accepts and moves on", async () => {
    const fail = (n: number) =>
      wave(0, { verdict: "fail", findings: [{ severity: "major", message: `problem ${n}` }] });
    await fail(1);
    expect((await nextJson()).storyId).toBe("S-004");
    await build("S-004");
    await fail(2);
    expect((await nextJson()).storyId).toBe("S-005");
    await build("S-005");
    process.exitCode = undefined;
    await fail(3);
    expect(w.last()).toContain("Wave 0 review failed 3 times");
    expect(state().escalation).toEqual({ checkpoint: "wave-0" });
    expect((await nextJson()).kind).toBe("paused");

    w.answer.value = undefined;
    process.exitCode = undefined;
    await w.run("review", "override", "--note", "the tokens are fine for an MVP");
    expect(process.exitCode).toBe(1); // needs a terminal
    expect(state().escalation).toBeDefined();

    w.answer.value = "override";
    process.exitCode = undefined;
    await w.run("review", "override", "--note", "the tokens are fine for an MVP");
    expect(state().wavesReviewed).toEqual([0]);
    expect(state().escalation).toBeUndefined();
    expect(state().reviewDecisions.at(-1)).toMatchObject({ checkpoint: "wave-0", action: "override" });
  });
});

describe("final testing", () => {
  /** Everything built and reviewed: the build is at the final-testing step. */
  async function reachFinalTesting() {
    await w.reachBuild();
    await finish("S-001");
    await wave(0);
    await finish("S-002");
    await finish("S-003");
    await wave(1);
    expect(await nextJson()).toMatchObject({ step: "final-testing", role: "cli" });
    w.lines.length = 0;
  }

  /** Create the tester's story and merge it. */
  async function writeFinalTests() {
    await w.run("test", "start");
    const id = state().finalTests!.storyId;
    expect(await nextJson()).toMatchObject({ step: "build", storyId: id, role: "tester" });
    await build(id, { "apps/web/e2e/final.spec.ts": "// the tester's tests\n" });
    expect(await nextJson()).toMatchObject({ step: "final-testing", role: "cli" });
    return id;
  }

  beforeEach(async () => {
    await reachFinalTesting();
  });

  test("the final tests are a story with one task per scenario, role and page", async () => {
    await w.run("test", "start");
    expect(w.last()).toContain("Created S-004: the final end-to-end tests");
    const s = story("S-004");
    expect(s).toMatchObject({ title: "Final end-to-end tests", repos: ["main"], wave: 2 });
    expect(s.acceptance).toEqual([
      'Scenario "Create a task" (R1): a Playwright test whose title contains the scenario name',
      'Scenario "Invite a member" (R2): a Playwright test whose title contains the scenario name',
      'Role "admin": a permission test whose title contains "admin" and "permission" (what this role may and may not do)',
      'Role "member": a permission test whose title contains "member" and "permission" (what this role may and may not do)',
      'Page "Board": an axe accessibility test whose title contains "Board" and "accessibility"',
      "The tests exercise the real built app, not mocks of the code under test",
    ]);
    expect((await item("S-004")).body).toContain('- [ ] Page "Board"');
    await w.run("test", "start");
    expect(w.last()).toContain("already S-004");
  });

  test("it cannot run before the tests are written and merged", async () => {
    await expect(w.run("test", "final")).rejects.toThrow(/written and merged first/);
    await w.run("test", "start");
    await expect(w.run("test", "final")).rejects.toThrow(/written and merged first/);
  });

  test("a complete run on a fresh environment passes, and the CLI writes a report the agent cannot forge", async () => {
    await writeFinalTests();
    w.ci.e2eTitles = GOOD_TITLES;
    w.ci.ran.length = 0;
    await w.run("test", "final");
    expect(w.all()).toContain("5/5 end-to-end tests passed, 0 scenarios, 0 roles and 0 pages without a passing test");
    expect(w.all()).toContain("Run mvpb done final-testing");
    // the environment was reset first, then the e2e step and the audit ran
    const ran = w.ci.ran;
    expect(ran.indexOf("docker compose down -v && docker compose up -d --wait")).toBeGreaterThanOrEqual(0);
    expect(ran.indexOf("docker compose down -v && docker compose up -d --wait")).toBeLessThan(ran.indexOf("pnpm install --frozen-lockfile"));
    expect(ran).toContain("pnpm e2e");
    expect(ran).toContain("pnpm audit --audit-level high --prod");
    expect(ran).not.toContain("pnpm lint"); // only what final testing needs

    const reportPath = join(w.root, w.base(), "reports/test-report.json");
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    expect(report).toMatchObject({ ok: true, environment: { fresh: true }, tests: { total: 5, passed: 5, failed: 0 }, missingScenarios: [], missingRoles: [], missingPages: [] });
    expect(report.audit).toEqual([expect.objectContaining({ ok: true })]);
    expect(report.secrets.ok).toBe(true);

    // forging it: edit the report, or write one by hand, and the CLI refuses
    writeFileSync(reportPath, JSON.stringify({ ...report, note: "edited" }));
    await w.run("done", "final-testing");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("changed after the CLI wrote it");
    expect(state().step).toBe("final-testing");

    await w.run("test", "final");
    process.exitCode = undefined;
    await w.run("done", "final-testing");
    expect(state().step).toBe("final-review");
  });

  test("the agent cannot pass final testing without the CLI having run it", async () => {
    await writeFinalTests();
    put(w.root, `${w.base()}/reports/test-report.json`, { ok: true, tests: { total: 99, passed: 99, failed: 0 } });
    await w.run("done", "final-testing");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("run by the CLI");
    expect(state().step).toBe("final-testing");
  });

  test("a scenario, role or page without a passing test fails, and comes back as one story to add them", async () => {
    await writeFinalTests();
    w.ci.e2eTitles = ["Create a task: a member adds a task", "admin permissions: only an admin can invite", "!member permissions: cannot invite"];
    await w.run("test", "final");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("Bug stories created");
    for (const needle of [
      'no passing test for scenario "Invite a member" (R2)',
      'no passing permission test for the role "member"',
      'no passing accessibility test for the page "Board"',
      "failing test: member permissions: cannot invite",
    ]) {
      expect(w.all()).toContain(needle);
    }
    const report = JSON.parse(readFileSync(join(w.root, w.base(), "reports/test-report.json"), "utf8"));
    expect(report.ok).toBe(false);

    // a failing report cannot be passed, and the build is back in the build loop with linked bug stories
    expect(state().step).toBe("build");
    const bugs = Object.values(state().stories).filter((s) => s.title.startsWith("Bug:") || s.title.startsWith("Add the missing"));
    expect(bugs.map((b) => b.title)).toEqual(["Bug: member permissions: cannot invite", "Add the missing end-to-end tests"]);
    expect(bugs[1]!.acceptance).toEqual([
      'Add a passing test for scenario "Invite a member" (R2)',
      'Add a passing permission test for the role "member"',
      'Add a passing accessibility test for the page "Board"',
    ]);
    await w.run("board", "sync");
    expect((await item(bugs[0]!.id)).kind).toBe("story");

    // the fixes land (the bug stories are built like any other story; their own checks now pass)
    w.ci.e2eTitles = GOOD_TITLES;
    for (const b of bugs) {
      expect((await nextJson()).storyId).toBe(b.id);
      await build(b.id);
    }
    expect(await nextJson()).toMatchObject({ step: "final-testing", role: "cli" });
    w.ci.e2eTitles = GOOD_TITLES;
    process.exitCode = undefined;
    await w.run("test", "final");
    expect(w.all()).toContain("All final checks passed");
    await w.run("done", "final-testing");
    expect(state().step).toBe("final-review");
  });

  test("a high-severity dependency vulnerability fails the run", async () => {
    await writeFinalTests();
    w.ci.e2eTitles = GOOD_TITLES;
    w.ci.auditFails = true;
    await w.run("test", "final");
    expect(process.exitCode).toBe(1);
    expect(w.all()).toContain("dependency audit found high-severity vulnerabilities");
    const report = JSON.parse(readFileSync(join(w.root, w.base(), "reports/test-report.json"), "utf8"));
    expect(report.audit[0]).toMatchObject({ ok: false });
    expect(report.audit[0].detail).toContain("left-pad");
    expect(Object.values(state().stories).some((s) => s.title === "Bug: fix high-severity dependency vulnerabilities")).toBe(true);
  });

  test("a committed secret fails the run, and the report never contains the secret itself", async () => {
    await writeFinalTests();
    const key = "AKIAABCDEFGHIJKLMNOP";
    w.commit(REPO, { "apps/api/src/config-leak.ts": `export const aws = "${key}";\n` }, "oops");
    w.ci.e2eTitles = GOOD_TITLES;
    await w.run("test", "final");
    expect(process.exitCode).toBe(1);
    expect(w.all()).toContain("possible secret (AWS access key) in team-task-tracker/apps/api/src/config-leak.ts:1");
    const raw = readFileSync(join(w.root, w.base(), "reports/test-report.json"), "utf8");
    expect(raw).not.toContain(key);
    expect(w.all()).not.toContain(key);
    const bug = Object.values(state().stories).find((s) => s.title === "Bug: remove committed secrets")!;
    expect(bug.acceptance).toEqual(["team-task-tracker/apps/api/src/config-leak.ts: remove the AWS access key and rotate it"]);
  });

  test("failing three times pauses for the user, and failing tests cannot be overridden", async () => {
    await writeFinalTests();
    for (let round = 1; round <= 3; round++) {
      w.ci.e2eTitles = ["!Create a task: broken"]; // the run finds a failure...
      process.exitCode = undefined;
      await w.run("test", "final");
      if (round < 3) {
        w.ci.e2eTitles = GOOD_TITLES; // ...the bug stories are fixed and merged like any story
        for (let n = await nextJson(), guard = 0; n.storyId && guard < 8; n = await nextJson(), guard++) await build(n.storyId);
        expect((await nextJson()).step).toBe("final-testing");
      }
    }
    expect(state().escalation).toEqual({ checkpoint: "final-testing" });
    expect(w.last()).toContain("Final testing failed 3 times");
    expect(w.last()).not.toContain("review override");
    expect((await nextJson()).kind).toBe("paused");

    w.answer.value = "override";
    await expect(w.run("review", "override", "--note", "ship it")).rejects.toThrow(/Failing final tests cannot be overridden/);
    await w.run("review", "retry", "--note", "look at the login flow");
    expect(state().escalation).toBeUndefined();
  });
});

describe("final review and the traceability matrix", () => {
  async function reachFinalReview(opts: { descopeR2?: boolean } = {}) {
    await w.reachBuild();
    await finish("S-001");
    await wave(0);
    await finish("S-002");
    if (opts.descopeR2) await w.run("descope", "S-003");
    else await finish("S-003");
    await wave(1);
    await nextJson();
    await w.run("test", "start");
    const id = state().finalTests!.storyId;
    await nextJson();
    await build(id, { "apps/web/e2e/final.spec.ts": "// tests\n" });
    w.ci.e2eTitles = opts.descopeR2
      ? ["Create a task: a member adds a task", "admin permissions: x", "member permissions: y", "Board page accessibility: z"]
      : GOOD_TITLES;
    await w.run("test", "final");
    await w.run("done", "final-testing");
    expect(state().step).toBe("final-review");
    w.lines.length = 0;
  }

  const matrix = () => JSON.parse(readFileSync(join(w.root, w.base(), "reports/traceability.json"), "utf8")) as { requirementId: string; status: string; note?: string; stories: { id: string }[]; scenarios: { name: string; tests: { title: string; passed: boolean }[] }[] }[];
  const finalReview = (over: object = {}) =>
    put(w.root, `${w.base()}/reviews/review-final.json`, {
      checkpoint: "final", verdict: "pass", summary: "The MVP matches the brief.", findings: [],
      traceability: [{ requirementId: "R1", status: "covered" }, { requirementId: "R2", status: "covered" }], ...over,
    });

  test("the CLI builds the matrix: requirement, story, scenario, test, result", async () => {
    await reachFinalReview();
    const rows = matrix();
    expect(rows.map((r) => [r.requirementId, r.status])).toEqual([["R1", "covered"], ["R2", "covered"]]);
    expect(rows[0]!.stories.map((s) => s.id)).toEqual(["S-002"]);
    expect(rows[0]!.scenarios[0]).toMatchObject({ name: "Create a task", tests: [{ title: "Create a task: a member adds a task and sees it", passed: true }] });
    const md = readFileSync(join(w.root, w.base(), "reports/traceability.md"), "utf8");
    expect(md).toContain("| R1: Members can create tasks");
    expect(md).toContain("PASS Create a task: a member adds a task and sees it");
  });

  test("a passing final review finishes the build: progress reaches 100% only now", async () => {
    await reachFinalReview();
    await w.run("status", "--json");
    expect(JSON.parse(w.last()).percent).toBeLessThan(100);
    finalReview();
    await w.run("done", "final-review");
    expect(w.last()).toBe("OK. Next: handover");
    await w.run("status", "--json");
    expect(JSON.parse(w.last()).percent).toBe(100);
  });

  test("the reviewer cannot claim coverage the matrix does not show, nor pass a build with a gap", async () => {
    await reachFinalReview();
    // doctor the matrix as an agent might; the reviewer's claim is checked against the CLI's file
    const path = join(w.root, w.base(), "reports/traceability.json");
    const rows = matrix();
    rows[1]!.status = "missing";
    writeFileSync(path, JSON.stringify(rows));
    finalReview();
    await w.run("done", "final-review");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("requirement R2 is marked covered, but the CLI found no spec scenario for it");
    expect(w.last()).toContain("still has requirements without a passing test (R2)");
    expect(state().step).toBe("final-review");
  });

  test("a descoped requirement appears as descoped by user, and is reported that way", async () => {
    await reachFinalReview({ descopeR2: true });
    expect(matrix().map((r) => [r.requirementId, r.status, r.note])).toEqual([
      ["R1", "covered", undefined],
      ["R2", "descoped", "descoped by user"],
    ]);
    expect(readFileSync(join(w.root, w.base(), "reports/traceability.md"), "utf8")).toContain("descoped by user");

    finalReview({ traceability: [{ requirementId: "R1", status: "covered" }, { requirementId: "R2", status: "covered" }] });
    await w.run("done", "final-review");
    expect(w.last()).toContain("requirement R2 is marked covered");
    process.exitCode = undefined;

    finalReview({ traceability: [{ requirementId: "R1", status: "covered" }, { requirementId: "R2", status: "descoped" }] });
    await w.run("done", "final-review");
    expect(w.last()).toBe("OK. Next: handover");
    await w.run("status", "--json");
    expect(JSON.parse(w.last()).percent).toBe(100);
  });

  test("a failing final review sends fix stories into the build; testing and review run again afterwards", async () => {
    await reachFinalReview();
    finalReview({
      verdict: "fail",
      findings: [{ severity: "major", requirementId: "R1", storyId: "S-002", message: "Creating a task loses the title on refresh" }],
      traceability: [{ requirementId: "R1", status: "missing" }, { requirementId: "R2", status: "covered" }],
    });
    await w.run("done", "final-review");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("The final review failed (round 1 of 3). Fix stories were created: S-005");
    expect(state().step).toBe("build");
    expect(state().finalTesting).toBeUndefined();
    expect(story("S-005")).toMatchObject({ requirements: ["R1"], repos: ["main"], status: "todo" });
    expect(existsSync(join(w.root, w.base(), "reviews/review-final.round-1.json"))).toBe(true);

    process.exitCode = undefined;
    expect((await nextJson()).storyId).toBe("S-005");
    await build("S-005");
    expect(await nextJson()).toMatchObject({ step: "final-testing", role: "cli" });
    await w.run("test", "final");
    await w.run("done", "final-testing");
    finalReview();
    await w.run("done", "final-review");
    expect(w.last()).toBe("OK. Next: handover");
  });

  test("three failed final reviews pause for the user", async () => {
    await reachFinalReview();
    for (let round = 1; round <= 3; round++) {
      finalReview({
        verdict: "fail",
        findings: [{ severity: "major", message: `issue ${round}` }],
        traceability: [{ requirementId: "R1", status: "missing" }, { requirementId: "R2", status: "covered" }],
      });
      await w.run("done", "final-review");
      if (round < 3) {
        for (let n = await nextJson(); n.storyId; n = await nextJson()) await build(n.storyId);
        await w.run("test", "final");
        await w.run("done", "final-testing");
      }
    }
    expect(state().escalation).toEqual({ checkpoint: "final" });
    expect(w.last()).toContain("The final review failed 3 times");
    w.answer.value = "override";
    await w.run("review", "override", "--note", "accepted by the product owner");
    expect(state().step).toBe("handover");
    expect(state().finalReviewPassed).toBe(true);
    expect(execFileSync("git", ["-C", repoDir(), "status", "--porcelain", "--", ".", ":(exclude)openspec"], { encoding: "utf8" }).trim()).toBe("");
  });
});
