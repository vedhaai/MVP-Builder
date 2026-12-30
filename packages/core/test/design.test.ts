import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  Engine,
  MAX_REVIEW_ROUNDS,
  ProductSpec,
  checkDesign,
  newState,
  parseReview,
  parseSpecFile,
  saveState,
  type DesignIO,
  type Ports,
} from "../src/index.js";

const spec = ProductSpec.parse({
  name: "Tracker",
  summary: "Track tasks",
  roles: [{ name: "member", description: "" }],
  entities: [{ name: "Task", description: "" }],
  pages: [{ name: "Board", description: "", roles: ["member"] }],
  journeys: [{ name: "j", steps: ["a"] }],
  requirements: [
    { id: "R1", text: "Create tasks", priority: "must" },
    { id: "R2", text: "Invite members", priority: "should" },
  ],
});

const GOOD_SPEC = `# Tasks
### Requirement R1: Members can create tasks
#### Scenario: Create a task
- **WHEN** a member submits a title
- **THEN** the task appears on the board
### Requirement R2: Admins invite members
#### Scenario: Invite
- **WHEN** an admin enters an email
- **THEN** an invite is sent
`;

const LONG = "The web app talks to the API over HTTPS; the API owns the database and sessions. ".repeat(4);

function files(over: Record<string, string | undefined> = {}): Record<string, string> {
  const base: Record<string, string | undefined> = {
    "architecture.md": LONG,
    "data-model.md": "Table task (id, title)",
    "page-map.md": "Board page at /board. Empty state: no tasks yet. Loading and error states: skeleton, then a retry message.", "design-system.md": "# Subject and audience\nA team task tracker for small teams.\n## Color\nInk #14171f, paper #f7f5f0, accent #0f766e, alert #b91c1c.\n## Type\nOne serif family for headings, system sans for body.\n## Layout\nLeft-aligned board.\n## Principles\nCalm and dense.\n## Review against generic defaults\nDropped the stock card grid.",
    "openapi.yaml": 'openapi: "3.1.0"\ninfo:\n  title: x\npaths:\n  /tasks:\n    get:\n      summary: list\n',
    "specs/tasks.md": GOOD_SPEC,
    ...over,
  };
  return Object.fromEntries(Object.entries(base).filter(([, v]) => v !== undefined)) as Record<string, string>;
}

const ioFor = (f: Record<string, string>): DesignIO => ({
  read: (p) => f[p.replace(/^base\//, "")],
  list: (dir) => Object.keys(f).filter((k) => k.startsWith(dir.replace(/^base\//, "") + "/")).map((k) => k.slice(dir.replace(/^base\//, "").length + 1)),
});

const check = (over: Record<string, string | undefined> = {}) => checkDesign(spec, ioFor(files(over)), "base");

describe("spec files (WHEN/THEN scenarios)", () => {
  test("parses requirements and scenarios", () => {
    const r = parseSpecFile("specs/tasks.md", GOOD_SPEC);
    expect(r.errors).toEqual([]);
    expect(r.requirementIds).toEqual(["R1", "R2"]);
    expect(r.scenarios.map((s) => `${s.requirementId}:${s.name}`)).toEqual(["R1:Create a task", "R2:Invite"]);
  });

  test("a scenario needs both WHEN and THEN; a requirement needs a scenario; scenarios need a requirement", () => {
    const r = parseSpecFile("s.md", "### Requirement R1: a\n#### Scenario: only when\n- **WHEN** x\n### Requirement R2: b\n");
    expect(r.errors).toEqual([
      's.md: scenario "only when" needs both a WHEN and a THEN',
      "s.md: requirement R1 has no valid scenario",
      "s.md: requirement R2 has no valid scenario",
    ]);
    expect(parseSpecFile("s.md", "#### Scenario: orphan\n- WHEN a THEN b\n").errors[0]).toContain("not under");
  });
});

describe("design check", () => {
  test("a complete design passes and reports measured coverage", () => {
    const c = check();
    expect(c.errors).toEqual([]);
    expect(c.covered).toEqual(["R1", "R2"]);
    expect(c.scenarios).toHaveLength(2);
  });

  test("flags missing files, thin architecture, unmentioned entities and pages", () => {
    expect(check({ "architecture.md": "short" }).errors.join()).toContain("too short");
    expect(check({ "data-model.md": "nothing here" }).errors.join()).toContain('entity "Task"');
    expect(check({ "page-map.md": "nothing" }).errors.join()).toContain('page "Board"');
    expect(check({ "design-system.md": undefined }).errors.join()).toContain("design-system.md is missing");
    const weak = check({ "design-system.md": "# Colors\nblue" }).errors.join();
    for (const part of ["Subject and audience", "at least 4 named hex", "Type section", "Layout section", "Principles section", "generic defaults"]) expect(weak).toContain(part);
    const noStates = check({ "page-map.md": "Board page at /board" }).errors.join();
    expect(noStates).toContain("empty state");
    expect(noStates).toContain("error states");
    expect(check({ "openapi.yaml": undefined }).errors).toContain("openapi.yaml is missing");
  });

  test("openapi must declare a version and endpoints", () => {
    expect(check({ "openapi.yaml": "swagger: '2.0'\npaths:\n  /x:\n" }).errors.join()).toContain("openapi: 3.x");
    expect(check({ "openapi.yaml": "openapi: 3.0.3\ninfo: {}\n" }).errors.join()).toContain('no "paths:"');
    expect(check({ "openapi.yaml": "openapi: 3.0.3\npaths:\n" }).errors.join()).toContain("no endpoints");
  });

  test("a static website's openapi.yaml may be a stub with no endpoints, but must still be a valid stub", () => {
    const stub = "openapi: 3.0.3\ninfo:\n  title: Static site, no API\npaths: {}\n";
    const staticCheck = (over: Record<string, string | undefined>) => checkDesign(spec, ioFor(files(over)), "base", { staticSite: true });
    expect(staticCheck({ "openapi.yaml": stub }).errors).toEqual([]);
    // the same stub is refused for a full-stack app, which must declare its endpoints
    expect(check({ "openapi.yaml": stub }).errors.join()).toContain('no "paths:"');
    expect(staticCheck({ "openapi.yaml": "swagger: '2.0'\npaths: {}\n" }).errors.join()).toContain("openapi: 3.x");
    expect(staticCheck({ "openapi.yaml": "openapi: 3.0.3\ninfo: {}\n" }).errors.join()).toContain("paths: {}");
    expect(staticCheck({ "openapi.yaml": undefined }).errors).toContain("openapi.yaml is missing");
  });

  test("every product requirement needs a scenario; unknown requirement IDs are rejected", () => {
    const onlyR1 = GOOD_SPEC.split("### Requirement R2")[0]!;
    const c = check({ "specs/tasks.md": onlyR1 });
    expect(c.errors).toEqual(["requirement R2 has no spec scenario (WHEN/THEN) in specs/"]);
    expect(c.covered).toEqual(["R1"]);
    expect(check({ "specs/extra.md": "### Requirement R9: x\n#### Scenario: s\n- WHEN a\n- THEN b\n" }).errors.join()).toContain("R9 is not in the product spec");
    expect(check({ "specs/tasks.md": undefined }).errors).toContain("specs/ has no *.md files");
  });
});

describe("review", () => {
  const base = {
    checkpoint: "plan",
    verdict: "pass",
    summary: "Good",
    findings: [],
    traceability: [
      { requirementId: "R1", status: "covered", specs: ["specs/tasks.md"] },
      { requirementId: "R2", status: "covered", specs: ["specs/tasks.md"] },
    ],
  };
  const opts = { checkpoint: "plan" as const, requirementIds: ["R1", "R2"], measuredCovered: ["R1", "R2"] };
  const parse = (o: object) => parseReview(JSON.stringify({ ...base, ...o }), opts);

  test("accepts a consistent pass", () => {
    expect(parse({}).errors).toEqual([]);
    expect(parse({ verdict: "pass_with_notes", findings: [{ severity: "minor", message: "typo" }] }).errors).toEqual([]);
  });

  test("a fail must say what to fix; a pass cannot carry blockers", () => {
    expect(parse({ verdict: "fail" }).errors.join()).toContain("needs at least one blocker or major");
    expect(parse({ findings: [{ severity: "major", message: "x" }] }).errors.join()).toContain("contradict a passing verdict");
    expect(parse({ verdict: "fail", findings: [{ severity: "blocker", message: "R2 is vague" }] }).errors).toEqual([]);
  });

  test("traceability must list every requirement; missing needs a fail", () => {
    expect(parse({ traceability: [base.traceability[0]] }).errors.join()).toContain("does not list requirement R2");
    const missing = [base.traceability[0], { requirementId: "R2", status: "missing" }];
    expect(parse({ traceability: missing }).errors.join()).toContain("marked missing but the verdict is not fail");
  });

  test("the CLI's measurement beats the reviewer's claim of coverage", () => {
    const r = parseReview(JSON.stringify(base), { ...opts, measuredCovered: ["R1"] });
    expect(r.errors).toEqual(["requirement R2 is marked covered, but the CLI found no spec scenario for it"]);
  });

  test("wrong checkpoint and bad JSON are rejected", () => {
    expect(parse({ checkpoint: "final" }).errors.join()).toContain('expected "plan"');
    expect(parseReview("nope", opts).errors).toEqual(["review is not valid JSON"]);
    expect(parseReview("{}", opts).errors.length).toBeGreaterThan(0);
  });
});

describe("plan-review rounds", () => {
  let root: string;
  const store = new Map<string, string>();
  const moved: string[] = [];
  const ports: Ports = {
    fileExists: (p) => store.has(p),
    readFile: (p) => store.get(p),
    listFiles: (dir) => [...store.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1)),
    moveFile: (from, to) => {
      store.set(to, store.get(from)!);
      store.delete(from);
      moved.push(to);
    },
  };

  const BASE = "spec/openspec";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "mvpb-review-"));
    store.clear();
    moved.length = 0;
    store.set(`${BASE}/product-spec.json`, JSON.stringify(spec));
    for (const [k, v] of Object.entries(files())) store.set(`${BASE}/${k}`, v);
    saveState(root, { ...newState("b1", "plan-review"), setup: { openspecDir: BASE } });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const review = (verdict: string, extra: object = {}) =>
    store.set(
      `${BASE}/reviews/review-plan.json`,
      JSON.stringify({
        checkpoint: "plan",
        verdict,
        summary: "s",
        findings: verdict === "fail" ? [{ severity: "major", message: "R2 scenario is vague" }] : [],
        traceability: [
          { requirementId: "R1", status: "covered" },
          { requirementId: "R2", status: verdict === "fail" ? "missing" : "covered" },
        ],
        ...extra,
      }),
    );

  test("a passing review moves on to the user's design approval", async () => {
    review("pass");
    const e = new Engine(root, ports);
    expect(await e.done("plan-review")).toEqual({ ok: true, next: "design-approve" });
    expect(e.state.step).toBe("design-approve");
  });

  test("a failing review sends the design back, archives the review, and tells the designer what to fix", async () => {
    review("fail");
    const e = new Engine(root, ports);
    const r = await e.done("plan-review");
    expect(r).toMatchObject({ ok: false });
    expect(r.ok === false && r.reason).toContain("round 1 of 3");
    expect(r.ok === false && r.reason).toContain("R2 scenario is vague");
    expect(e.state.step).toBe("design");
    expect(store.has(`${BASE}/reviews/review-plan.json`)).toBe(false);
    expect(moved).toEqual([`${BASE}/reviews/review-plan.round-1.json`]);
  });

  test("after three failed rounds the build pauses for the user; retry resets, override accepts", async () => {
    const e = new Engine(root, ports);
    for (let i = 1; i <= MAX_REVIEW_ROUNDS; i++) {
      saveState(root, { ...e.state, step: "plan-review" });
      review("fail");
      await e.done("plan-review");
    }
    expect(e.state.step).toBe("plan-review");
    expect(e.next()).toMatchObject({ kind: "paused", reason: expect.stringContaining("failed 3 times") });
    expect(await e.done("plan-review")).toMatchObject({ ok: false });

    e.retryReview("simplify R2");
    expect(e.state).toMatchObject({ step: "design", reviewRounds: { plan: 0 } });
    expect(e.state.reviewDecisions.at(-1)).toMatchObject({ action: "retry", note: "simplify R2" });

    saveState(root, { ...e.state, step: "plan-review", pauseReason: "x", escalation: { checkpoint: "plan" } });
    e.overrideReview("good enough for an MVP");
    expect(e.state.step).toBe("design-approve");
    expect(e.state.reviewDecisions.at(-1)).toMatchObject({ action: "override" });
    expect(() => e.overrideReview("again")).toThrow(/no escalated review/);
  });

  test("a review that disagrees with the CLI's measurement is rejected, not accepted", async () => {
    store.set(`${BASE}/specs/tasks.md`, GOOD_SPEC.split("### Requirement R2")[0]!);
    review("pass");
    const r = await new Engine(root, ports).done("plan-review");
    expect(r.ok === false && r.reason).toContain("marked covered, but the CLI found no spec scenario");
  });

  test("design-approve hashes the design, spec files and the review; later edits are caught", async () => {
    review("pass");
    const hashed: string[][] = [];
    const p: Ports = { ...ports, hashFiles: (paths) => (hashed.push(paths), paths.map((x) => store.get(x)).join("|")) };
    const e = new Engine(root, p);
    await e.done("plan-review");
    expect(e.approve()).toMatchObject({ ok: true, next: "publish-design" });
    expect(hashed[0]).toEqual(expect.arrayContaining([`${BASE}/openapi.yaml`, `${BASE}/reviews/review-plan.json`, `${BASE}/specs/tasks.md`]));
    expect((await e.verify()).ok).toBe(true);
    store.set(`${BASE}/specs/tasks.md`, "changed");
    const issue = (await e.verify()).issues.join();
    expect(issue).toContain("approved files changed after approval");
    // only the file that changed is named, not all of the approved files
    expect(issue).toContain(`${BASE}/specs/tasks.md`);
    expect(issue).not.toContain(`${BASE}/openapi.yaml`);
    expect(e.staleApprovals()[0]?.changed).toEqual([`${BASE}/specs/tasks.md`]);
  });

  test("publish-design is done by the CLI, not by the agent", async () => {
    saveState(root, { ...newState("b1", "publish-design"), setup: { openspecDir: BASE } });
    const e = new Engine(root, ports);
    expect(await e.done("publish-design")).toMatchObject({ ok: false, reason: expect.stringContaining("mvpb publish") });
    e.completeCliStep("publish-design");
    expect(e.state.step).toBe("stories");
  });
});
