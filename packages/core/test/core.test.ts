import { appendFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  ActionLog,
  Engine,
  ReplanError,
  ScopeApprovalRequired,
  applyReplan,
  importPlan,
  loadState,
  newState,
  progressPercent,
  saveState,
  statePath,
  type PlannedStory,
  type Ports,
  type State,
} from "../src/index.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mvpb-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const planned = (key: string, over: Partial<PlannedStory> = {}): PlannedStory => ({
  key,
  title: `Story ${key}`,
  acceptance: [],
  dependsOn: [],
  repos: ["app"],
  points: 2,
  wave: 0,
  requirements: ["R1"],
  ...over,
});

function buildState(plan: PlannedStory[], step: State["step"] = "build"): State {
  return importPlan({ ...newState("b1", step), setup: { openspecDir: "spec" } }, plan);
}

describe("state", () => {
  test("round-trips and leaves no temp files", () => {
    saveState(root, newState("b1"));
    expect(loadState(root).buildId).toBe("b1");
    expect(readdirSync(join(root, ".mvpb")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  test("rejects an invalid state file", () => {
    saveState(root, newState("b1"));
    appendFileSync(statePath(root), "garbage");
    expect(() => loadState(root)).toThrow();
  });
});

describe("action log", () => {
  test("once() runs a side effect a single time", async () => {
    const log = new ActionLog(root);
    let calls = 0;
    const make = () => log.once("b1:S-001:create-item", async () => `item-${++calls}`);
    expect(await make()).toBe("item-1");
    expect(await make()).toBe("item-1");
    expect(calls).toBe(1);
  });

  test("a torn last line is tolerated and repaired", () => {
    const log = new ActionLog(root);
    log.record("k1", "r1");
    appendFileSync(log.path, '{"key":"k2","resu');
    expect(log.read().torn).toBe(true);
    expect(log.get("k1")).toBe("r1");
    expect(log.repair()).toBe(true);
    expect(log.read().torn).toBe(false);
  });
});

describe("story identity and replan", () => {
  test("assigns CLI IDs and rewrites dependency keys", () => {
    const s = buildState([planned("a"), planned("b", { dependsOn: ["a"] })]);
    expect(Object.keys(s.stories)).toEqual(["S-001", "S-002"]);
    expect(s.stories["S-002"]!.dependsOn).toEqual(["S-001"]);
  });

  test("rejects cycles", () => {
    expect(() =>
      buildState([planned("a", { dependsOn: ["b"] }), planned("b", { dependsOn: ["a"] })]),
    ).toThrow(ReplanError);
  });

  test("split closes the original, links replacements, rewires dependents", () => {
    const s = buildState([planned("a"), planned("b", { dependsOn: ["a"] })]);
    const out = applyReplan(s, [
      { op: "split", id: "S-001", into: [planned("x"), planned("y")] },
    ]);
    expect(out.stories["S-001"]!.status).toBe("split");
    expect(out.stories["S-001"]!.replacedBy).toEqual(["S-003", "S-004"]);
    expect(out.stories["S-003"]!.splitFrom).toBe("S-001");
    expect(out.stories["S-002"]!.dependsOn.sort()).toEqual(["S-003", "S-004"]);
  });

  test("items are never deleted; remove closes with a reason", () => {
    const s = buildState([planned("a")]);
    const out = applyReplan(s, [{ op: "remove", id: "S-001", reason: "not needed" }], {
      scopeApproved: true,
    });
    expect(out.stories["S-001"]!.status).toBe("removed");
    expect(out.stories["S-001"]!.note).toBe("not needed");
  });

  test("scope changes need approval; pure split/reorder do not", () => {
    const s = buildState([planned("a")]);
    expect(() => applyReplan(s, [{ op: "add", story: planned("n") }])).toThrow(
      ScopeApprovalRequired,
    );
    expect(() => applyReplan(s, [{ op: "modify", id: "S-001", changes: { wave: 2 } }])).not.toThrow();
    expect(() =>
      applyReplan(s, [{ op: "split", id: "S-001", into: [planned("x"), planned("y")] }]),
    ).not.toThrow();
  });

  test("merged stories are immutable", () => {
    const s = buildState([planned("a")]);
    s.stories["S-001"]!.status = "merged";
    expect(() => applyReplan(s, [{ op: "modify", id: "S-001", changes: { wave: 1 } }])).toThrow(
      /immutable/,
    );
  });

  test("a replan never reuses IDs", () => {
    const s = buildState([planned("a")]);
    const out = applyReplan(s, [{ op: "add", story: planned("a") }], { scopeApproved: true });
    expect(Object.keys(out.stories)).toEqual(["S-001", "S-002"]);
  });
});

describe("progress", () => {
  test("merged points over in-scope points; caps at 99 until final review", () => {
    const s = buildState([planned("a"), planned("b")]);
    s.stories["S-001"]!.status = "merged";
    expect(progressPercent(s)).toBe(50);
    s.stories["S-002"]!.status = "descoped";
    expect(progressPercent(s)).toBe(99);
    s.finalReviewPassed = true;
    expect(progressPercent(s)).toBe(100);
  });
});

describe("engine", () => {
  const files = new Set<string>();
  const ports = (measure?: Ports["measure"]): Ports => ({
    fileExists: (p) => files.has(p),
    ...(measure ? { measure } : {}),
  });
  beforeEach(() => files.clear());

  test("walks the early steps and refuses to advance without outputs", async () => {
    saveState(root, newState("b1"));
    const e = new Engine(root, ports());
    const first = e.next();
    expect(first).toMatchObject({ kind: "step", step: "intake", role: "interviewer" });

    const fail = await e.done("intake");
    expect(fail.ok).toBe(false);
    files.add(".mvpb/draft/product-spec.json");
    files.add(".mvpb/draft/requirement.md");
    expect(await e.done("intake")).toEqual({ ok: true, next: "plan" });
    expect(await e.done("intake")).toMatchObject({ ok: false });
  });

  test("setup requires its answers", async () => {
    saveState(root, newState("b1", "setup"));
    const e = new Engine(root, ports());
    const r = await e.done("setup");
    expect(r).toMatchObject({ ok: false, missing: ["platform", "layout", "frontend", "backend", "database", "openspecDir"] });
  });

  test("build: respects dependencies, waves and CLI-measured results", async () => {
    saveState(root, buildState([planned("a"), planned("b", { dependsOn: ["a"], wave: 1 })]));
    let pass = true;
    const e = new Engine(root, ports(async () => ({ passed: pass })));

    expect(e.next()).toMatchObject({ step: "build", storyId: "S-001" });
    expect(e.state.stories["S-001"]!.status).toBe("in_progress");
    expect(await e.done("S-001")).toMatchObject({ ok: true });

    expect(e.next()).toMatchObject({ step: "wave-review", wave: 0 });
    files.add("spec/reviews/review-wave-0.json");
    expect(await e.done("wave-review", { wave: 0 })).toMatchObject({ ok: true });

    expect(e.next()).toMatchObject({ step: "build", storyId: "S-002" });
    pass = true;
    await e.done("S-002");
    expect(e.next()).toMatchObject({ step: "wave-review", wave: 1 });
    files.add("spec/reviews/review-wave-1.json");
    await e.done("wave-review", { wave: 1 });
    expect(e.next()).toMatchObject({ kind: "step", step: "final-testing" });
  });

  test("five failures block a story; independent stories keep going; dependents wait", async () => {
    saveState(
      root,
      buildState([
        planned("a"),
        planned("b", { dependsOn: ["a"], wave: 1 }),
        planned("c", { wave: 1 }),
      ]),
    );
    const e = new Engine(root, ports(async (s) => ({ passed: s.id !== "S-001", detail: "red" })));

    e.next();
    for (let i = 0; i < 5; i++) {
      expect((await e.done("S-001")).ok).toBe(false);
      if (i < 4) e.next();
    }
    expect(e.state.stories["S-001"]!.status).toBe("blocked");
    expect(e.status().blocked).toEqual(["S-001"]);

    // wave 0 completes with S-001 excluded; its review records the blocked story
    expect(e.next()).toMatchObject({ step: "wave-review", wave: 0 });
    files.add("spec/reviews/review-wave-0.json");
    await e.done("wave-review", { wave: 0 });

    // S-002 waits on the blocked story; S-003 (later wave, independent) is still handed out
    expect(e.next()).toMatchObject({ step: "build", storyId: "S-003" });
    await e.done("S-003");
    expect(e.next()).toMatchObject({ step: "wave-review", wave: 1 });
    files.add("spec/reviews/review-wave-1.json");
    await e.done("wave-review", { wave: 1 });

    // nothing left but blocked work: paused, final testing never starts
    const paused = e.next();
    expect(paused.kind).toBe("paused");
    expect(e.state.step).toBe("build");
  });

  test("unblock resets attempts; descope marks the story and frees dependents", async () => {
    const s = buildState([planned("a"), planned("b", { dependsOn: ["a"] })]);
    s.stories["S-001"]!.status = "blocked";
    s.stories["S-001"]!.attempts = 3;
    s.wavesReviewed = [0];
    saveState(root, s);
    const e = new Engine(root, ports(async () => ({ passed: true })));
    expect(e.next().kind).toBe("paused");

    e.unblock("S-001", "use the other API");
    expect(e.state.stories["S-001"]).toMatchObject({ status: "in_progress", attempts: 0 });

    const s2 = e.state;
    s2.stories["S-001"]!.status = "blocked";
    saveState(root, s2);
    e.descope("S-001");
    expect(e.state.stories["S-001"]).toMatchObject({ status: "descoped", note: "descoped by user" });
    expect(e.next()).toMatchObject({ step: "build", storyId: "S-002" });
  });

  test("full run reaches complete; 100% only after final review", async () => {
    saveState(root, buildState([planned("a")], "final-testing"));
    const e = new Engine(root, { ...ports(), hashFiles: (paths) => paths.join("|") });
    files.add("spec/reports/test-report.json");
    // the agent cannot pass final testing by writing a report: the CLI must have recorded its own run
    expect((await e.done("final-testing")).ok).toBe(false);
    e.recordFinalTesting({ hash: "spec/reports/test-report.json", ok: true });
    await e.done("final-testing");
    expect(e.status().percent).toBeLessThan(100);
    files.add("spec/reviews/review-final.json");
    files.add("spec/reports/readiness.json");
    await e.done("final-review");
    expect(e.status().percent).toBe(100);
    // the handover is the CLI's job: the agent cannot finish the build by saying so
    files.add("spec/reports/handover.md");
    expect(await e.done("handover")).toMatchObject({ ok: false, reason: expect.stringContaining("mvpb handover") });
    e.completeBuild();
    expect(e.next()).toEqual({ kind: "complete" });
  });

  test("verify reports missing items and branches and repairs the log", async () => {
    const s = buildState([planned("a")]);
    s.stories["S-001"]!.externalId = "42";
    s.stories["S-001"]!.branch = "mvpb/S-001";
    s.stories["S-001"]!.status = "in_progress";
    saveState(root, s);
    new ActionLog(root).record("k", "r");
    appendFileSync(new ActionLog(root).path, '{"torn');

    const e = new Engine(root, {
      fileExists: () => false,
      itemState: async () => undefined,
      branchHead: async () => undefined,
    });
    const r = await e.verify();
    expect(r.ok).toBe(false);
    expect(r.issues).toHaveLength(2);
    expect(r.repaired).toHaveLength(1);
    expect(existsSync(statePath(root))).toBe(true);
  });
});
