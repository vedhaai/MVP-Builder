import { describe, expect, test } from "vitest";
import {
  ProductSpec,
  buildTraceability,
  descopedRequirementIds,
  fixStoriesFromFindings,
  renderTraceabilityMd,
  type Story,
} from "../src/index.js";

const spec = ProductSpec.parse({
  name: "T", summary: "s",
  roles: [{ name: "member", description: "" }],
  entities: [{ name: "Task", description: "" }],
  pages: [{ name: "Board", description: "", roles: [] }],
  journeys: [{ name: "j", steps: ["a"] }],
  requirements: [
    { id: "R1", text: "Create tasks", priority: "must" },
    { id: "R2", text: "Invite members", priority: "should" },
    { id: "R3", text: "Export", priority: "could" },
  ],
});

const story = (id: string, status: Story["status"], requirements: string[]): Story => ({
  id, title: id, acceptance: [], dependsOn: [], repos: ["main"], points: 1, wave: 0, requirements, status,
  attempts: 0, replacedBy: [], repoState: {},
});
const stories = (list: Story[]) => Object.fromEntries(list.map((s) => [s.id, s]));
const scenarios = [
  { requirementId: "R1", name: "Create a task", file: "specs/a.md" },
  { requirementId: "R2", name: "Invite a member", file: "specs/a.md" },
  { requirementId: "R3", name: "Export tasks", file: "specs/a.md" },
];
const pass = (title: string) => ({ title, passed: true });

describe("traceability matrix", () => {
  test("covered needs a merged story, a scenario, and a passing test for every scenario", () => {
    const rows = buildTraceability({
      spec,
      stories: stories([story("S-001", "merged", ["R1"]), story("S-002", "merged", ["R2"]), story("S-003", "merged", ["R3"])]),
      scenarios,
      tests: [pass("Create a task: works"), pass("Invite a member: works"), pass("Export tasks: works")],
    });
    expect(rows.map((r) => r.status)).toEqual(["covered", "covered", "covered"]);
    expect(rows[0]!.scenarios[0]!.tests).toEqual([pass("Create a task: works")]);
    expect(rows[0]!.stories).toEqual([{ id: "S-001", title: "S-001", status: "merged" }]);
  });

  test("a missing test, a failing test or an unmerged story each leave the requirement missing, with the reason", () => {
    const rows = buildTraceability({
      spec,
      stories: stories([story("S-001", "merged", ["R1"]), story("S-002", "in_review", ["R2"]), story("S-003", "merged", ["R3"])]),
      scenarios,
      tests: [{ title: "Create a task: broken", passed: false }, pass("Invite a member: ok")],
    });
    expect(rows.map((r) => r.status)).toEqual(["missing", "missing", "missing"]);
    expect(rows[0]!.note).toBe('scenario "Create a task" has a failing test');
    expect(rows[1]!.note).toBe("no merged story delivers it");
    expect(rows[2]!.note).toBe('scenario "Export tasks" has no test');
  });

  test("before final testing there are no tests, so nothing is covered yet", () => {
    const rows = buildTraceability({ spec, stories: stories([story("S-001", "merged", ["R1"])]), scenarios, tests: undefined });
    expect(rows[0]).toMatchObject({ status: "missing", note: 'scenario "Create a task" has no test' });
  });

  test("a requirement whose stories were all descoped is descoped by the user, never covered", () => {
    const list = stories([story("S-001", "merged", ["R1"]), story("S-002", "descoped", ["R2"]), story("S-003", "descoped", ["R3"]), story("S-004", "merged", ["R3"])]);
    const rows = buildTraceability({ spec, stories: list, scenarios, tests: [pass("Create a task: ok")] });
    expect(rows[1]).toMatchObject({ status: "descoped", note: "descoped by user" });
    expect(rows[2]!.status).toBe("missing"); // R3 still has a live story, so it is not descoped
    expect([...descopedRequirementIds(spec, list)]).toEqual(["R2"]);
  });

  test("split and removed stories are not counted as delivering anything", () => {
    const list = stories([story("S-001", "split", ["R1"]), story("S-002", "merged", ["R1"])]);
    const rows = buildTraceability({ spec, stories: list, scenarios, tests: [pass("Create a task")] });
    expect(rows[0]!.status).toBe("covered");
  });

  test("the markdown shows pass/fail per test and says when a scenario has no test", () => {
    const md = renderTraceabilityMd(
      buildTraceability({ spec, stories: stories([story("S-001", "merged", ["R1"]), story("S-002", "descoped", ["R2"])]), scenarios, tests: [pass("Create a task: ok")] }),
    );
    expect(md).toContain("| R1: Create tasks | covered | S-001 (merged) | Create a task: PASS Create a task: ok |");
    expect(md).toContain("descoped by user");
    expect(md).toContain("NO TEST");
  });
});

describe("fix stories from findings", () => {
  const list = stories([{ ...story("S-001", "merged", ["R1"]), repos: ["web", "api"] }]);
  const opts = { wave: 2, label: "wave 2 review, round 1", layout: "separate" };

  test("one story per blocker or major finding, none for minor ones", () => {
    const planned = fixStoriesFromFindings(
      [{ severity: "major", message: "Login loses the session" }, { severity: "minor", message: "typo" }, { severity: "blocker", message: "No migrations in CI" }],
      list,
      opts,
    );
    expect(planned.map((p) => p.title)).toEqual(["Fix: Login loses the session", "Fix: No migrations in CI"]);
    expect(planned.every((p) => p.wave === 2 && p.points === 2 && p.dependsOn.length === 0)).toBe(true);
    expect(new Set(planned.map((p) => p.key)).size).toBe(2);
  });

  test("a finding that names a story lands in that story's repos and keeps its requirement", () => {
    const [p] = fixStoriesFromFindings([{ severity: "major", storyId: "S-001", requirementId: "R1", message: "x" }], list, opts);
    expect(p).toMatchObject({ repos: ["web", "api"], requirements: ["R1"] });
    expect(p!.acceptance).toEqual(["x", "Raised against S-001 (wave 2 review, round 1)"]);
  });

  test("with no story named it falls back to the first repo of the layout", () => {
    expect(fixStoriesFromFindings([{ severity: "major", message: "x" }], list, opts)[0]!.repos).toEqual(["web"]);
    expect(fixStoriesFromFindings([{ severity: "major", message: "x" }], list, { ...opts, layout: "monorepo" })[0]!.repos).toEqual(["main"]);
  });

  test("a long finding makes a short title", () => {
    const [p] = fixStoriesFromFindings([{ severity: "major", message: "word ".repeat(60) }], list, opts);
    expect(p!.title.length).toBeLessThanOrEqual(75);
  });
});
