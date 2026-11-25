import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { put } from "./fixtures.js";
import { GOOD_TITLES, nextJson, state } from "./flows.js";
import { createWorld, type World } from "./world.js";

/**
 * M14, the part that can run without real services: the team task tracker built from an empty folder
 * with the separate-repos layout, every gate crossed, against the fake GitHub. (The monorepo run is in
 * handover.test.ts. The real runs on GitHub and Azure DevOps need the user's accounts.)
 */
let w: World;
beforeEach(async () => {
  w = createWorld();
  process.exitCode = undefined;
  await w.store.set("github", "gho_" + "d".repeat(36));
});
afterEach(() => w.cleanup());

const web = { owner: "alice", name: "shop-web" };
const api = { owner: "alice", name: "shop-api" };

async function mergeEverywhere(id: string) {
  const s = state(w).stories[id]!;
  for (const [role, ref] of [["api", api], ["web", web]] as const) {
    const n = s.repoState[role]?.prNumber;
    if (n) await w.provider.postStatus(ref, (await w.provider.getPullRequest(ref, n))!.headSha, "success", "checks");
  }
  await w.run("done", id);
  expect(state(w).stories[id]!.status).toBe("merged");
}

async function buildStory(id: string) {
  const n = await nextJson(w);
  expect(n.storyId).toBe(id);
  w.commit("shop-api", { [`src/${id}.ts`]: `export const a = 1;\n` }, `${id}: api`);
  w.commit("shop-web", { [`src/${id}.ts`]: `export const w = 1;\n` }, `${id}: web`);
  await w.run("done", id);
  await mergeEverywhere(id);
}

const reviewWave = async (n: number) => {
  const excluded = Object.values(state(w).stories).filter((s) => s.wave === n && s.status !== "merged").map((s) => s.id);
  put(w.root, `${w.base()}/reviews/review-wave-${n}.json`, { checkpoint: "wave", verdict: "pass", summary: "ok", excludedStories: excluded });
  await w.run("done", "wave-review", "--wave", String(n));
};

describe("dogfood: separate repositories", () => {
  test("from an empty folder to a handed-over build, with a PR per repo and the board closed out", async () => {
    await w.reachBuild("separate");
    await buildStory("S-001");
    await reviewWave(0);
    await buildStory("S-002");
    await buildStory("S-003");
    await reviewWave(1);

    expect(await nextJson(w)).toMatchObject({ step: "final-testing", role: "cli" });
    await w.run("test", "start");
    const testStory = state(w).finalTests!.storyId;
    await nextJson(w);
    w.commit("shop-web", { "e2e/final.spec.ts": "// tests\n" }, "final tests");
    await w.run("done", testStory);
    await mergeEverywhere(testStory);

    w.ci.e2eTitles = GOOD_TITLES;
    await w.run("test", "final");
    await w.run("done", "final-testing");
    expect(state(w).step).toBe("final-review");
    put(w.root, `${w.base()}/reviews/review-final.json`, {
      checkpoint: "final", verdict: "pass", summary: "Matches the brief.", findings: [],
      traceability: [{ requirementId: "R1", status: "covered" }, { requirementId: "R2", status: "covered" }],
    });
    await w.run("done", "final-review");

    // the spec repo has no required check, so the docs PR merges at once
    await w.run("handover");
    expect(w.all()).toContain("MERGED: Handover merged");
    expect(state(w).completed).toBe(true);
    await w.run("status", "--json");
    expect(JSON.parse(w.last()).percent).toBe(100);
    const items = await w.provider.listWorkItems(api);
    expect(items.filter((i) => i.kind === "story").every((i) => i.closed)).toBe(true);
    expect(w.all()).not.toContain("gho_");
  });
});
