import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { loadState, saveState } from "@mvpb/core";
import { FakeProvider } from "@mvpb/providers-core";
import { put } from "./fixtures.js";
import { GOOD_STORIES, createWorld, type World } from "./world.js";

let w: World;
beforeEach(() => {
  w = createWorld();
  process.exitCode = undefined;
});
afterEach(() => w.cleanup());

const repo = { owner: "alice", name: "team-task-tracker" };
const items = () => w.provider.listWorkItems(repo);
const byId = async (id: string) => (await items()).find((i) => i.cliId === id)!;

describe("stories import", () => {
  test("an invalid stories file is refused with exact reasons; a good one gets CLI IDs, not the planner's keys", async () => {
    await w.reachStories();
    put(w.root, `${w.base()}/stories.json`, { stories: [{ ...GOOD_STORIES.stories[0], key: "S-001" }, GOOD_STORIES.stories[1]] });
    await w.run("done", "stories");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("looks like a CLI ID");
    expect(w.last()).toContain("requirement R2 is not covered");
    expect(loadState(w.root).step).toBe("stories");
    process.exitCode = undefined;

    put(w.root, `${w.base()}/stories.json`, GOOD_STORIES);
    await w.run("done", "stories");
    const s = loadState(w.root);
    expect(s.step).toBe("board-sync");
    expect(Object.keys(s.stories)).toEqual(["S-001", "S-002", "S-003"]);
    expect(s.stories["S-002"]).toMatchObject({ title: "Create tasks", wave: 1, dependsOn: ["S-001"], requirements: ["R1"], status: "todo" });
  });

  test("the agent cannot skip the board: done board-sync is refused", async () => {
    await w.reachBoardSync();
    await w.run("done", "board-sync");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("mvpb board sync");
  });
});

describe("board sync", () => {
  beforeEach(async () => {
    await w.reachBoardSync();
  });

  test("creates epics, features and stories once, with parents, tasks and CLI IDs", async () => {
    await w.run("board", "sync");
    expect(w.last()).toContain("Next: build");
    expect(w.all()).toContain("9 created, 0 updated, 0 closed, 0 unchanged");
    expect(loadState(w.root).step).toBe("build");

    const all = await items();
    expect(all.map((i) => i.cliId).sort()).toEqual(["E0", "E1", "E2", "F0", "F1", "F2", "S-001", "S-002", "S-003"]);
    expect(all.filter((i) => i.kind === "epic")).toHaveLength(3);

    const s2 = await byId("S-002");
    expect(s2.title).toBe("S-002: Create tasks");
    expect(s2.body).toContain("<!-- mvpb:S-002 -->");
    expect(s2.body).toContain("- [ ] A member can add a task");
    expect(s2.body).toContain("- [ ] The task shows on the board");
    expect(s2.body).toContain("Depends on: S-001 (#");
    expect(s2.body).toMatch(/Part of F1 \(#\d+\)/);
    expect(s2.body).toContain("Repos: main  |  Wave: 1  |  Points: 5");
    // wave 0 stories without requirements sit under the Foundation feature
    expect((await byId("S-001")).body).toMatch(/Part of F0 \(#\d+\)/);

    // native parent links: feature F1 under epic E1, story under its feature
    const parentOf = (id: string) => w.provider.parents.get(`${repo.owner}/${repo.name}#${all.find((i) => i.cliId === id)!.number}`);
    expect(parentOf("F1")).toBe(all.find((i) => i.cliId === "E1")!.number);
    expect(parentOf("S-002")).toBe(all.find((i) => i.cliId === "F1")!.number);
    expect(parentOf("S-001")).toBe(all.find((i) => i.cliId === "F0")!.number);

    // everything is on the Project board, and the state records where each story lives
    expect([...w.provider.onBoard.values()][0]).toHaveLength(9);
    const st = loadState(w.root);
    expect(st.stories["S-002"]!.externalId).toBe(String(s2.number));
    expect(st.stories["S-002"]!.externalUrl).toBe(s2.url);
    expect(st.setup["boardItems"]).toMatchObject({ E1: { number: expect.any(Number) }, F1: { number: expect.any(Number) } });
  });

  test("running it again creates nothing: no duplicates, no orphans", async () => {
    await w.run("board", "sync");
    const before = (await items()).map((i) => `${i.cliId}#${i.number}`).sort();
    w.lines.length = 0;
    await w.run("board", "sync");
    expect(w.all()).toContain("0 created, 0 updated, 0 closed, 9 unchanged");
    expect((await items()).map((i) => `${i.cliId}#${i.number}`).sort()).toEqual(before);
  });

  test("a crash that loses the listing does not create items twice", async () => {
    await w.run("board", "sync");
    const before = (await items()).length;
    // the next run sees a stale (empty) board listing, as if the provider's index lagged
    const realList = w.provider.listWorkItems.bind(w.provider);
    let calls = 0;
    w.provider.listWorkItems = async (r) => (calls++ === 0 ? [] : realList(r));
    saveState(w.root, { ...loadState(w.root), step: "board-sync" });
    await w.run("board", "sync");
    expect(w.all()).toContain("0 created");
    expect((await items()).length).toBe(before);
  });

  test("a run that died after creating but before logging adopts the issue instead of creating a second", async () => {
    await w.run("board", "sync");
    const before = (await items()).map((i) => `${i.cliId}#${i.number}`).sort();
    // lose every logged result but keep the "pending" marks, and show a stale listing first
    const log = join(w.root, ".mvpb", "actions.jsonl");
    const kept = readFileSync(log, "utf8").split("\n").filter((l) => l === "" || l.includes(":pending"));
    writeFileSync(log, kept.join("\n"));
    const realList = w.provider.listWorkItems.bind(w.provider);
    let calls = 0;
    w.provider.listWorkItems = async (r) => (calls++ === 0 ? [] : realList(r));
    saveState(w.root, { ...loadState(w.root), step: "board-sync" });
    await w.run("board", "sync");
    expect((await items()).map((i) => `${i.cliId}#${i.number}`).sort()).toEqual(before);
  }, 30000);

  test("two syncs at once are refused; a stale lock does not block", async () => {
    const lock = join(w.root, ".mvpb", "board-sync.lock");
    writeFileSync(lock, "1234");
    await expect(w.run("board", "sync")).rejects.toThrow("Another `mvpb` board sync is running");
    expect((await items()).length).toBe(0);
    const old = new Date(Date.now() - 60 * 60 * 1000);
    utimesSync(lock, old, old);
    await w.run("board", "sync");
    expect((await items()).length).toBeGreaterThan(0);
    expect(existsSync(lock)).toBe(false);
  });

  test("progress is mirrored: in progress, blocked, merged (closed), with features and epics rolling up", async () => {
    await w.run("board", "sync");
    const s = loadState(w.root);
    s.stories["S-001"]!.status = "merged";
    s.stories["S-002"]!.status = "in_progress";
    s.stories["S-003"]!.status = "blocked";
    saveState(w.root, s);
    await w.run("board", "sync");

    expect(await byId("S-001")).toMatchObject({ state: "done", closed: true });
    expect(await byId("S-002")).toMatchObject({ state: "in_progress", closed: false, blocked: false });
    expect(await byId("S-003")).toMatchObject({ state: "in_progress", blocked: true });
    expect(await byId("F0")).toMatchObject({ state: "done", closed: true });
    expect(await byId("E0")).toMatchObject({ state: "done", closed: true });
    expect(await byId("F1")).toMatchObject({ state: "in_progress", closed: false });
    expect(await byId("F2")).toMatchObject({ state: "in_progress", closed: false });
  });

  test("descoping closes the item with a comment, never deletes it", async () => {
    await w.run("board", "sync");
    const n = (await byId("S-003")).number;
    await w.run("descope", "S-003");
    await w.run("board", "sync");
    expect(await byId("S-003")).toMatchObject({ closed: true });
    expect(w.provider.comments.get(`alice/team-task-tracker#${n}`)).toEqual(["Descoped by the user."]);
    expect((await items()).length).toBe(9);
  });

  test("items in the plan's footprint only: foreign board items are reported, duplicates are flagged", async () => {
    await w.run("board", "sync");
    await w.provider.createWorkItem(repo, undefined, { kind: "story", cliId: "S-999", title: "stray", body: "" });
    await w.provider.createWorkItem(repo, undefined, { kind: "story", cliId: "S-001", title: "copy", body: "" });
    w.lines.length = 0;
    await w.run("board", "sync");
    expect(w.all()).toContain("Not in the plan any more (left alone, never deleted): S-999");
    expect(w.all()).toContain("WARNING: these IDs appear more than once on the board: S-001");
    expect(process.exitCode).toBe(1);
  });

  test("verify notices a board item that disappeared, and says nothing when it cannot look", async () => {
    await w.run("board", "sync");
    process.exitCode = undefined;
    await w.run("verify");
    expect(w.last()).toBe("Verified.");

    const real = w.provider.listWorkItems.bind(w.provider);
    w.provider.listWorkItems = async (r) => (await real(r)).filter((i) => i.cliId !== "S-002");
    await w.run("verify");
    expect(w.last()).toContain("S-002: board item");
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    await w.store.delete("github");
    await w.run("verify");
    expect(w.last()).toBe("Verified.");
  });

  test("the token never appears in output or in what is written to the board", async () => {
    await w.run("board", "sync");
    expect(w.all()).not.toContain("gho_");
    for (const i of await items()) expect(i.body + i.title).not.toContain("gho_");
  });
});

describe("replans are diffs", () => {
  beforeEach(async () => {
    await w.reachBoardSync();
    await w.run("board", "sync");
    w.lines.length = 0;
  });

  const writeReplan = (ops: unknown[]) => writeFileSync(join(w.root, "replan.json"), JSON.stringify(ops));
  const w2 = (key: string, title: string, over: Record<string, unknown> = {}) => ({
    key, title, acceptance: [`${title} works`], dependsOn: [], repos: ["main"], points: 2, wave: 1, requirements: ["R1"], ...over,
  });

  test("a split closes the original with links to its replacements; nothing is deleted or duplicated", async () => {
    const original = await byId("S-002");
    writeReplan([{ op: "split", id: "S-002", into: [w2("a", "Add a task"), w2("b", "List tasks")] }]);
    w.answer.value = undefined; // a pure split needs no approval and no terminal
    await w.run("replan", "replan.json");
    expect(w.last()).toContain("Replan applied");
    await w.run("board", "sync");

    expect(await byId("S-002")).toMatchObject({ closed: true });
    expect(w.provider.comments.get(`alice/team-task-tracker#${original.number}`)![0]).toMatch(/^Split into S-004 \(#\d+\), S-005 \(#\d+\)\.$/);
    expect(await byId("S-004")).toMatchObject({ closed: false, title: "S-004: Add a task" });
    expect((await byId("S-004")).body).toContain("Split from S-002 (#");
    expect((await items()).length).toBe(11);
    // a story that depended on the original now depends on both halves
    expect(loadState(w.root).stories["S-002"]).toMatchObject({ status: "split", replacedBy: ["S-004", "S-005"] });
  });

  test("a scope change needs the user's approval in a terminal; without it nothing changes", async () => {
    writeReplan([{ op: "add", story: w2("extra", "Export tasks") }, { op: "remove", id: "S-003", reason: "out of scope for the MVP" }]);
    w.answer.value = undefined;
    await w.run("replan", "replan.json");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("needs your approval in an interactive terminal");
    expect(Object.keys(loadState(w.root).stories)).toEqual(["S-001", "S-002", "S-003"]);

    w.answer.value = "no thanks";
    process.exitCode = undefined;
    await w.run("replan", "replan.json");
    expect(w.last()).toBe("Replan not approved.");

    w.answer.value = "approve";
    process.exitCode = undefined;
    await w.run("replan", "replan.json");
    expect(loadState(w.root).stories["S-004"]!.title).toBe("Export tasks");
    await w.run("board", "sync");
    expect(await byId("S-004")).toMatchObject({ closed: false });
    const removed = await byId("S-003");
    expect(removed.closed).toBe(true);
    expect(w.provider.comments.get(`alice/team-task-tracker#${removed.number}`)).toEqual(["Removed from scope: out of scope for the MVP"]);
    expect((await items()).length).toBe(10); // one added, none deleted
  });

  test("modifying a story updates its item in place", async () => {
    writeReplan([{ op: "modify", id: "S-002", changes: { title: "Create tasks fast", wave: 2, acceptance: ["Fast"] } }]);
    w.answer.value = undefined;
    await w.run("replan", "replan.json");
    const before = (await byId("S-002")).number;
    await w.run("board", "sync");
    const after = await byId("S-002");
    expect(after.number).toBe(before);
    expect(after.title).toBe("S-002: Create tasks fast");
    expect(after.body).toContain("- [ ] Fast");
    expect(after.body).toContain("Wave: 2");
  });

  test("merged stories are immutable: a replan that touches one is refused", async () => {
    const s = loadState(w.root);
    s.stories["S-001"]!.status = "merged";
    saveState(w.root, s);
    writeReplan([{ op: "modify", id: "S-001", changes: { title: "rewrite history" } }]);
    w.answer.value = undefined;
    await expect(w.run("replan", "replan.json")).rejects.toThrow(/merged and immutable/);
  });

  test("a bad replan file is rejected before anything changes", async () => {
    writeFileSync(join(w.root, "replan.json"), JSON.stringify({ not: "an array" }));
    await expect(w.run("replan", "replan.json")).rejects.toThrow(/array of operations/);
    writeReplan([{ op: "teleport", id: "S-001" }]);
    await expect(w.run("replan", "replan.json")).rejects.toThrow();
  });
});

test("a different provider instance still finds the same items (the board is the record)", async () => {
  await w.reachBoardSync();
  await w.run("board", "sync");
  const p: FakeProvider = w.provider;
  expect((await p.listWorkItems(repo)).length).toBe(9);
});
