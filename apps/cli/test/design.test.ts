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

const TOKEN = "gho_" + "d".repeat(36);
const GOOD_SPEC = `# Tasks
### Requirement R1: Members can create tasks
#### Scenario: Create a task
- **WHEN** a member submits a title
- **THEN** the task appears on the board
### Requirement R2: Admins invite members
#### Scenario: Invite a member
- **WHEN** an admin enters an email
- **THEN** an invite is sent
`;
const LONG = "The web app talks to the API over HTTPS; the API owns the database and the sessions. ".repeat(4);

let root: string;
let lines: string[];
let store: MemoryTokenStore;
let provider: FakeProvider;
let askAnswer: string | undefined;
let gitLog: string[][];

const fakeGit: Services["git"] = async (args, opts): Promise<GitResult> => {
  gitLog.push(args);
  const remoteOf = () => execFileSync("git", ["-C", opts.cwd, "remote", "get-url", "origin"], { encoding: "utf8" }).trim();
  const refOf = () => {
    const [owner, name] = remoteOf().replace("https://fake.test/", "").replace(".git", "").split("/");
    return { owner: owner!, name: name! };
  };
  if (args[0] === "clone") {
    execFileSync("git", ["init", "-q", "-b", "main", args[2]!]);
    execFileSync("git", ["-C", args[2]!, "remote", "add", "origin", args[1]!]);
    return { code: 0, stdout: "", stderr: "" };
  }
  if (args[0] === "push") {
    const branch = args.at(-1)!;
    if (branch === "main") provider.markPushed(refOf());
    else provider.pushBranch(refOf(), branch);
    return { code: 0, stdout: "", stderr: "" };
  }
  if (args[0] === "fetch") return { code: 0, stdout: "", stderr: "" };
  // the server merged the PR; locally that is a fast-forward to the design branch
  if (args[0] === "merge") return runGit(["merge", "--ff-only", "mvpb/design"], opts);
  return runGit(args, opts);
};

const services = (): Services => ({ store, clientId: "c", providerFor: () => provider, requestDeviceCode, pollForToken, git: fakeGit });
const run = (...args: string[]) =>
  buildProgram({ root, out: (l) => lines.push(l), services: services(), ask: async () => askAnswer }).parseAsync(["node", "mvpb", ...args]);
const all = () => lines.join("\n");
const last = () => lines.at(-1)!;

async function reachDesign(layout: "monorepo" | "separate" = "monorepo") {
  askAnswer = "approve";
  await run("init");
  put(root, `${DRAFT}/requirement.md`, "Build a team task tracker.");
  put(root, `${DRAFT}/product-spec.json`, validSpec);
  await run("done", "intake");
  put(root, `${DRAFT}/plan.json`, validPlan);
  await run("done", "plan");
  await run("approve");
  if (layout === "separate") {
    for (const [k, v] of [["platform", "github"], ["name", "shop"], ["owner", "alice"], ["repoMode", "create-new"], ["layout", "separate"]] as const) {
      await run("setup", "answer", k, v);
    }
  }
  await run("setup", "defaults");
  await run("setup", "apply");
  expect(loadState(root).step).toBe("design");
}

const base = () => String(loadState(root).setup["openspecDir"]);
const writeDesign = (over: Record<string, string> = {}) => {
  const b = base();
  const f: Record<string, string> = {
    "architecture.md": LONG,
    "data-model.md": "Table task (id, title)",
    "page-map.md": "Board page at /board. Empty state: no tasks yet. Loading and error states: skeleton, then a retry message.", "design-system.md": "# Subject and audience\nA team task tracker for small teams.\n## Color\nInk #14171f, paper #f7f5f0, accent #0f766e, alert #b91c1c.\n## Type\nOne serif family for headings, system sans for body.\n## Layout\nLeft-aligned board.\n## Principles\nCalm and dense.\n## Review against generic defaults\nDropped the stock card grid.",
    "openapi.yaml": 'openapi: "3.1.0"\ninfo:\n  title: x\npaths:\n  /tasks:\n    get:\n      summary: list\n',
    "specs/tasks.md": GOOD_SPEC,
    ...over,
  };
  for (const [k, v] of Object.entries(f)) put(root, `${b}/${k}`, v);
};
const writeReview = (verdict: "pass" | "fail") =>
  put(root, `${base()}/reviews/review-plan.json`, {
    checkpoint: "plan",
    verdict,
    summary: verdict === "pass" ? "The design delivers the brief." : "R2 is not testable.",
    findings: verdict === "fail" ? [{ severity: "major", requirementId: "R2", message: "R2 scenario is vague" }] : [{ severity: "minor", message: "name the roles in page-map" }],
    traceability: [
      { requirementId: "R1", status: "covered", specs: ["specs/tasks.md"] },
      { requirementId: "R2", status: verdict === "fail" ? "missing" : "covered", specs: ["specs/tasks.md"] },
    ],
    unrequestedScope: verdict === "pass" ? ["an audit log nobody asked for"] : [],
  });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mvpb-design-"));
  lines = [];
  gitLog = [];
  store = new MemoryTokenStore();
  provider = new FakeProvider();
  process.exitCode = undefined;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  process.exitCode = undefined;
});

const prOf = async (name = "team-task-tracker") => (await provider.findOpenPullRequest({ owner: "alice", name }, "mvpb/design"))!;
const pushes = () => gitLog.filter((a) => a[0] === "push" && a.at(-1) === "mvpb/design").length;

describe("design, review, approval, publish", () => {
  beforeEach(async () => {
    await store.set("github", TOKEN);
    await reachDesign();
    lines = [];
  });

  test("the whole flow: design, failing review, redo, passing review, user approval, PR gated on the check, merge", async () => {
    // an incomplete design is refused with exact reasons
    writeDesign({ "specs/tasks.md": GOOD_SPEC.split("### Requirement R2")[0]! });
    await run("done", "design");
    expect(process.exitCode).toBe(1);
    expect(last()).toContain("requirement R2 has no spec scenario");
    process.exitCode = undefined;

    writeDesign();
    await run("done", "design");
    expect(last()).toBe("OK. Next: plan-review");

    // the reviewer rejects it: the design goes back, the review is kept as round 1
    writeReview("fail");
    await run("done", "plan-review");
    expect(process.exitCode).toBe(1);
    expect(last()).toContain("round 1 of 3");
    expect(last()).toContain("R2 scenario is vague");
    expect(loadState(root).step).toBe("design");
    expect(existsSync(join(root, base(), "reviews/review-plan.round-1.json"))).toBe(true);
    process.exitCode = undefined;

    await run("done", "design");
    writeReview("pass");
    await run("done", "plan-review");
    expect(last()).toBe("OK. Next: design-approve");

    // the agent cannot approve; the user can, and sees the reviewer's findings
    await run("done", "design-approve");
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    lines = [];
    await run("approve");
    expect(all()).toContain("Reviewer verdict: pass");
    expect(all()).toContain("[minor] name the roles in page-map");
    expect(all()).toContain("[scope nobody asked for] an audit log nobody asked for");
    expect(all()).toContain("specs/tasks.md");
    expect(loadState(root).step).toBe("publish-design");

    // this repo already has a CI workflow (on disk), so the PR waits for its check
    const repoDir = join(root, "team-task-tracker");
    put(repoDir, ".github/workflows/ci.yml", "name: ci\njobs:\n  checks:\n    runs-on: ubuntu-latest\n");
    // publish: branch + PR, then WAITING because the required check has not reported
    await run("publish");
    expect(last()).toMatch(/^WAITING: Waiting for the required check "checks"/);
    expect(loadState(root).step).toBe("publish-design");
    const pr = await prOf();
    expect(pr.baseBranch).toBe("main");

    // running it again does not open a second PR or push the branch again
    await run("publish");
    expect((await prOf()).number).toBe(pr.number);
    expect(pushes()).toBe(1);

    // a red check fails loudly and does not merge
    await provider.postStatus({ owner: "alice", name: "team-task-tracker" }, pr.headSha, "failure", "checks");
    await run("publish");
    expect(last()).toMatch(/^FAILED: The required check "checks" failed/);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;

    // green: merged, local main synced, on to the stories
    await provider.postStatus({ owner: "alice", name: "team-task-tracker" }, pr.headSha, "success", "checks");
    await run("publish");
    expect(last()).toMatch(/^MERGED: Design merged/);
    expect(loadState(root).step).toBe("stories");
    expect((await provider.getPullRequest({ owner: "alice", name: "team-task-tracker" }, pr.number))?.state).toBe("merged");
    const repo = join(root, "team-task-tracker");
    expect(execFileSync("git", ["-C", repo, "branch", "--show-current"], { encoding: "utf8" }).trim()).toBe("main");
    expect(readFileSync(join(repo, "openspec/specs/tasks.md"), "utf8")).toContain("Requirement R1");
    expect(execFileSync("git", ["-C", repo, "log", "--format=%s"], { encoding: "utf8" })).toContain("docs: design and plan review");

    // what the user approved is still what is on disk (the stand-in workflow was never part of the design)
    rmSync(join(repo, ".github"), { recursive: true, force: true });
    process.exitCode = undefined;
    await run("verify");
    expect(last(), all()).toBe("Verified.");
    expect(process.exitCode).toBeUndefined();
  });

  test("a new project has no CI yet: the design PR does not wait for a check that can never come", async () => {
    writeDesign();
    await run("done", "design");
    writeReview("pass");
    await run("done", "plan-review");
    await run("approve");
    await run("publish");
    expect(last()).toMatch(/^MERGED: Design merged/);
    expect(loadState(root).step).toBe("stories");
  });

  test("the design commit holds only openspec/, and no token appears anywhere", async () => {
    writeDesign();
    await run("done", "design");
    writeReview("pass");
    await run("done", "plan-review");
    await run("approve");
    await run("publish");
    const show = execFileSync("git", ["-C", join(root, "team-task-tracker"), "show", "--name-only", "--format=", "mvpb/design"], { encoding: "utf8" });
    expect(show.split("\n").filter(Boolean).every((f) => f.startsWith("openspec/"))).toBe(true);
    expect(show).toContain("openspec/openapi.yaml");
    expect(all()).not.toContain(TOKEN);
    expect(gitLog.every((a) => !a.join(" ").includes(TOKEN))).toBe(true);
  });

  test("editing the design after approval is caught before anything else runs", async () => {
    writeDesign();
    await run("done", "design");
    writeReview("pass");
    await run("done", "plan-review");
    await run("approve");
    put(root, `${base()}/architecture.md`, LONG + " and a surprise change");
    await run("next", "--json");
    expect(JSON.parse(last())).toMatchObject({ kind: "verify-failed" });
  });

  test("three failed reviews pause for the user: retry with guidance, or an interactive override", async () => {
    writeDesign();
    for (let i = 1; i <= 3; i++) {
      await run("done", "design");
      writeReview("fail");
      await run("done", "plan-review");
    }
    expect(last()).toContain("failed 3 times");
    await run("next", "--json");
    expect(JSON.parse(last())).toMatchObject({ kind: "paused" });

    askAnswer = undefined; // an agent's shell has no terminal
    process.exitCode = undefined;
    await run("review", "override", "--note", "ship it");
    expect(process.exitCode).toBe(1);
    expect(last()).toContain("interactive terminal");
    expect(loadState(root).step).toBe("plan-review");

    askAnswer = "override";
    process.exitCode = undefined;
    await run("review", "override", "--note", "good enough for an MVP");
    expect(loadState(root).step).toBe("design-approve");
    askAnswer = "approve";
    lines = [];
    await run("approve");
    expect(all()).toContain("you overrode a failing plan review (good enough for an MVP)");
    expect(loadState(root).step).toBe("publish-design");
  });

  test("retry reopens the design with the user's guidance", async () => {
    writeDesign();
    for (let i = 1; i <= 3; i++) {
      await run("done", "design");
      writeReview("fail");
      await run("done", "plan-review");
    }
    await run("review", "retry", "--note", "make R2 about invites only");
    expect(loadState(root).step).toBe("design");
    expect(loadState(root).reviewDecisions.at(-1)).toMatchObject({ action: "retry", note: "make R2 about invites only" });
  });
});

describe("separate repos", () => {
  test("the design goes to the spec repo, which needs no status check, so it merges at once", async () => {
    await store.set("github", TOKEN);
    await reachDesign("separate");
    expect(base()).toBe("shop-spec/openspec");
    writeDesign();
    await run("done", "design");
    writeReview("pass");
    await run("done", "plan-review");
    await run("approve");
    await run("publish");
    expect(last()).toMatch(/^MERGED:/);
    expect(loadState(root).step).toBe("stories");
    expect((await provider.getPullRequest({ owner: "alice", name: "shop-spec" }, 1))?.state).toBe("merged");
  });
});

test("publish needs the token and the right step", async () => {
  await run("init");
  await expect(run("publish")).rejects.toThrow(/mvpb login github/);
  await store.set("github", TOKEN);
  await expect(run("publish")).rejects.toThrow(/Nothing to publish/);
});
