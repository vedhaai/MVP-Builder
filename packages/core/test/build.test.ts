import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { Engine, importPlan, newState, saveState, type Measurement, type PlannedStory, type Story } from "../src/index.js";

const planned = (key: string, over: Partial<PlannedStory> = {}): PlannedStory => ({
  key, title: key, acceptance: ["a"], dependsOn: [], repos: ["main"], points: 2, wave: 0, requirements: [], ...over,
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mvpb-build-"));
  saveState(root, importPlan({ ...newState("b1", "build"), setup: { openspecDir: "spec" } }, [planned("a"), planned("b", { dependsOn: ["a"], wave: 1 })]));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const engine = (results: Measurement[]) => {
  const calls: Story[] = [];
  const e = new Engine(root, { fileExists: () => false, measure: async (s) => (calls.push(s), results.shift() ?? { passed: true }) });
  return { e, calls };
};

describe("measured results", () => {
  test("a pass that is only in review keeps the story open and is handed out again, to the CLI", async () => {
    const { e } = engine([{ passed: true, status: "in_review", detail: "PR opened", updates: { repoState: { main: { baselineSha: "abc", prNumber: 7 } } } }, { passed: true }]);
    e.next();
    const r = await e.done("S-001");
    expect(r).toEqual({ ok: true, next: "build", note: "PR opened" });
    expect(e.state.stories["S-001"]).toMatchObject({ status: "in_review", repoState: { main: { prNumber: 7 } } });

    // in-flight work comes before new stories; an in-review story waits for the CLI, not the coder
    expect(e.next()).toMatchObject({ step: "build", storyId: "S-001", role: "cli", awaitingMerge: true });
    expect(await e.done("S-001")).toMatchObject({ ok: true });
    expect(e.state.stories["S-001"]!.status).toBe("merged");
    // wave 0 is now settled, so its review comes before the next wave's first story
    expect(e.next()).toMatchObject({ step: "wave-review", wave: 0 });
  });

  test("waiting is not a failure: no attempt is spent", async () => {
    const { e } = engine([{ passed: true, status: "waiting", detail: "Uncommitted changes" }]);
    e.next();
    const r = await e.done("S-001");
    expect(r).toEqual({ ok: false, reason: "Uncommitted changes" });
    expect(e.state.stories["S-001"]).toMatchObject({ status: "in_progress", attempts: 0 });
  });

  test("a failure after review reopens the story on the same branch and counts; five block it", async () => {
    const { e } = engine([{ passed: true, status: "in_review" }, { passed: false, detail: "CI failed" }, { passed: false, detail: "red again" }, { passed: false, detail: "still red" }, { passed: false, detail: "red 4" }, { passed: false, detail: "red 5" }]);
    e.next();
    await e.done("S-001");
    expect(await e.done("S-001")).toEqual({ ok: false, reason: "CI failed" });
    expect(e.state.stories["S-001"]).toMatchObject({ status: "in_progress", attempts: 1, note: "CI failed" });
    for (let i = 0; i < 4; i++) await e.done("S-001");
    expect(e.state.stories["S-001"]).toMatchObject({ status: "blocked", attempts: 5 });
    expect(e.state.pauseReason).toContain("blocked after 5 failed attempts");
  });

  test("updates are recorded even when the attempt fails (the CLI learned something)", async () => {
    const { e } = engine([{ passed: false, detail: "red", updates: { repoState: { main: { baselineSha: "abc" } } } }]);
    e.next();
    await e.done("S-001");
    expect(e.state.stories["S-001"]!.repoState).toEqual({ main: { baselineSha: "abc" } });
  });

  test("progress counts only merged stories, not stories in review", async () => {
    const { e } = engine([{ passed: true, status: "in_review" }]);
    e.next();
    await e.done("S-001");
    expect(e.status().percent).toBe(0);
  });

  test("a story that is not in flight cannot be finished", async () => {
    const { e } = engine([]);
    expect(await e.done("S-001")).toMatchObject({ ok: false, reason: expect.stringContaining("not in progress") });
  });
});
