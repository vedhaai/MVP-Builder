import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { startCommands } from "../src/handover.js";
import { REPO, nextJson, ref, reachHandover, state } from "./flows.js";
import { createWorld, type World } from "./world.js";

let w: World;
beforeEach(async () => {
  w = createWorld();
  process.exitCode = undefined;
  await w.store.set("github", "gho_" + "h".repeat(36));
});
afterEach(() => w.cleanup());

const reports = () => join(w.root, w.base(), "reports");
const read = (p: string) => readFileSync(join(reports(), p), "utf8");
const docsPr = async () => (await w.provider.findOpenPullRequest(ref, "mvpb/handover"))!;

/** The handover PR goes through the same required check as every other change. */
async function finishHandover() {
  await w.run("handover");
  const pr = await docsPr();
  await w.provider.postStatus(ref, pr.headSha, "success", "checks");
  await w.run("handover");
}

describe("handover", () => {
  test("the agent cannot finish the build by saying so", async () => {
    await reachHandover(w);
    await w.run("done", "handover");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("mvpb handover");
    expect(state(w).completed).toBe(false);
  });

  test("it starts only after the final review", async () => {
    await w.reachBuild();
    await expect(w.run("handover")).rejects.toThrow(/after the final review/);
  });

  test("the final documentation goes through a PR and the required check, then the build is complete at 100%", async () => {
    await reachHandover(w);
    await w.run("handover");
    expect(w.all()).toContain("Wrote the handover report and the local run guide");
    expect(w.last()).toMatch(/^WAITING: Waiting for the required check "checks"/);
    expect(state(w).completed).toBe(false);

    const pr = await docsPr();
    await w.provider.postStatus(ref, pr.headSha, "success", "checks");
    await w.run("handover");
    expect(w.all()).toContain("MERGED: Handover merged");
    expect(w.last()).toContain("The project is done.");
    expect(w.last()).toContain("You can start it now");
    expect(w.last()).toContain("pnpm db:migrate");
    expect(w.last()).toContain("Run locally");
    expect(w.last()).toContain("https://fake.test/alice/team-task-tracker");
    expect(w.last().trim().endsWith("Thank you from MVP Builder.")).toBe(true);
    expect(state(w).completed).toBe(true);
    expect(await nextJson(w)).toEqual({ kind: "complete" });
    await w.run("next");
    expect(w.last()).toContain("The project is done.");
    expect(w.last()).toContain("Thank you from MVP Builder.");
    await w.run("status", "--json");
    expect(JSON.parse(w.last())).toMatchObject({ percent: 100, completed: true });
    expect((await w.provider.getPullRequest(ref, pr.number))?.state).toBe("merged");
  });

  test("the handover PR carries the planning artifacts and only those", async () => {
    await reachHandover(w);
    await w.run("handover");
    const files = execFileSync("git", ["-C", join(w.root, REPO), "show", "--name-only", "--format=", "mvpb/handover"], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    expect(files.every((f) => f.startsWith("openspec/"))).toBe(true);
    for (const f of ["openspec/reports/handover.md", "openspec/reports/run-guide.md", "openspec/reports/test-report.json", "openspec/reports/traceability.md", "openspec/reviews/review-final.json"]) {
      expect(files, f).toContain(f);
    }
    // after the merge the whole record is on main
    await w.provider.postStatus(ref, (await docsPr()).headSha, "success", "checks");
    await w.run("handover");
    const tracked = execFileSync("git", ["-C", join(w.root, REPO), "ls-files", "openspec"], { encoding: "utf8" });
    for (const f of ["openspec/stories.json", "openspec/product-spec.json", "openspec/openapi.yaml", "openspec/reviews/review-plan.json", "openspec/reviews/review-wave-0.json", "openspec/reports/handover.md"]) {
      expect(tracked, f).toContain(f);
    }
  });

  test("a red check on the documentation PR fails loudly and does not finish the build", async () => {
    await reachHandover(w);
    await w.run("handover");
    await w.provider.postStatus(ref, (await docsPr()).headSha, "failure", "checks");
    process.exitCode = undefined;
    await w.run("handover");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toMatch(/^FAILED: The required check "checks" failed/);
    expect(state(w).completed).toBe(false);
  });

  test("running it again after the report is written does not rewrite it", async () => {
    await reachHandover(w);
    await w.run("handover");
    const first = read("handover.md");
    const stamp = state(w).setup["handoverWritten"];
    await w.run("handover");
    expect(read("handover.md")).toBe(first);
    expect(state(w).setup["handoverWritten"]).toBe(stamp);
    expect(w.all().match(/Wrote the handover report/g)).toHaveLength(1);
  });
});

describe("the handover report says what was measured", () => {
  test("a clean build: where things are, how to run it, the measured results, the matrix, the stories", async () => {
    await reachHandover(w);
    await w.run("handover");
    const md = read("handover.md");

    for (const needle of [
      "# Team Task Tracker: handover",
      "## Things only you can do",
      "Have a lawyer read any legal text",
      "Test a restore from backup once",
      "4 stories merged (16 points)",
      "Repository: https://fake.test/alice/team-task-tracker (folder `team-task-tracker`)",
      "Board: https://fake.test/alice/projects/1",
      "`team-task-tracker/openspec/reports/run-guide.md`",
      "    cd team-task-tracker",
      "    docker compose up -d --wait",
      "Final testing ran on a fresh environment",
      "5 of 5 end-to-end tests passed",
      "Spec scenarios with a passing test: 2 of 2",
      "User roles with a permission test: 2 of 2",
      "Pages with an accessibility (axe) test: 1 of 1",
      "Dependency audit: no high-severity vulnerabilities",
      "Secret scan: nothing found",
      "| R1: Members can create tasks | covered |",
      "| R2: Admins can invite members | covered |",
      "| S-002: Create tasks | 1 | 5 | merged | [main PR](https://fake.test/alice/team-task-tracker/pull/",
      "None: nothing was overridden, descoped or left unprotected.",
      "Not set up. It is optional",
    ]) {
      expect(md, needle).toContain(needle);
    }
    expect(md).not.toContain("gho_");
  });

  test("it carries the local run guide as its own file, with how to check and reset", async () => {
    await reachHandover(w);
    await w.run("handover");
    const guide = read("run-guide.md");
    for (const needle of ["# Run Team Task Tracker locally", "Frontend: react", "Database: postgres", "cd team-task-tracker", "docker compose up -d --wait", "pnpm install --frozen-lockfile", "pnpm db:migrate", "pnpm e2e", "`DATABASE_URL`"]) {
      expect(guide, needle).toContain(needle);
    }
  });

  test("decisions are listed: descoped requirements, accepted integrity flags", async () => {
    await reachHandover(w, { descopeS3: true, integrityOnS2: true });
    await w.run("handover");
    const md = read("handover.md");
    expect(md).toContain('S-003 "Invite members" was descoped by the user.');
    expect(md).toContain("| R2: Admins can invite members | descoped by user |");
    expect(md).toContain("S-003: Invite members | 1 | 3 | descoped by user | none");
    expect(md).toContain("the reviewer accepted the test-integrity flag `test-file-deleted:team-task-tracker/apps/api/test/auth.test.ts`: The auth tests moved into the shared suite in this story.");
    expect(md).toContain("3 stories merged");
    expect(md).not.toContain("None: nothing was overridden");
  });

  test("a main branch that could not be protected is called out as a warning", async () => {
    await reachHandover(w);
    const s = state(w);
    const { saveState } = await import("@mvpb/core");
    saveState(w.root, { ...s, setup: { ...s.setup, protection: { main: { protected: false, method: "none", reason: "needs a paid plan" } } } });
    await w.run("handover");
    expect(read("handover.md")).toContain("WARNING: main in the main repo is NOT protected (needs a paid plan)");
  });

  test("the preview is described as it really is: not set up, set up, deployed, failed", async () => {
    await reachHandover(w);
    w.answer.value = "create";
    await w.run("preview", "setup");
    const { buildHandover } = await import("../src/handover.js");
    const { Engine } = await import("@mvpb/core");
    const engine = new Engine(w.root, { fileExists: () => true });
    expect(buildHandover(w.root, engine).report).toContain("Set up but not deployed yet (resource group rg-team-task-tracker-preview)");

    const rec = state(w).setup["preview"] as Record<string, unknown>;
    engine.updateSetup({ preview: { ...rec, lastDeploy: { status: "succeeded", runUrl: "r", at: "2026-11-25T10:00:00Z", url: "https://web.example.azurecontainerapps.io" } } });
    const ok = buildHandover(w.root, engine).report;
    expect(ok).toContain("Live preview: https://web.example.azurecontainerapps.io");
    expect(ok).toContain("Live at https://web.example.azurecontainerapps.io");

    engine.updateSetup({ preview: { ...rec, lastDeploy: { status: "failed", runUrl: "https://github.com/x/actions/runs/1", at: "2026-11-25T10:00:00Z" } } });
    expect(buildHandover(w.root, engine).report).toContain("The last deploy FAILED (https://github.com/x/actions/runs/1)");
  });
});

describe("a full dogfood run, end to end", () => {
  test("from nothing to a finished, handed-over build with every gate crossed", async () => {
    await reachHandover(w);
    await finishHandover();
    expect(state(w)).toMatchObject({ completed: true, finalReviewPassed: true, step: "handover" });
    const stories = Object.values(state(w).stories);
    expect(stories.every((s) => s.status === "merged")).toBe(true);
    // every story has a merged PR; the spec location holds the whole record
    expect(existsSync(join(reports(), "handover.md"))).toBe(true);
    expect(execFileSync("git", ["-C", join(w.root, REPO), "branch", "--show-current"], { encoding: "utf8" }).trim()).toBe("main");
    const log = execFileSync("git", ["-C", join(w.root, REPO), "log", "--format=%s", "-n", "30"], { encoding: "utf8" });
    expect(log).toContain("docs: handover report, reviews and test results");
    expect(log).toContain("docs: design and plan review");
    // the board is closed out
    const items = await w.provider.listWorkItems(ref);
    expect(items.filter((i) => i.kind === "story").every((i) => i.closed && i.state === "done")).toBe(true);
    // nothing token-shaped ever reached output
    expect(w.all()).not.toContain("gho_");
  });
});

describe("the start commands in the handover report", () => {
  const guide = ["# Run it", "## Start it", "", "### app", "", "```", "cd app", "npm ci && npx playwright install --with-deps chromium", "```", "", "## Check it", "", "```", "cd app", "npm test", "```"].join("\n");
  test("come from the Start it section, whatever the package manager", () => {
    expect(startCommands(guide)).toEqual(["cd app", "npm ci && npx playwright install --with-deps chromium"]);
  });
});
