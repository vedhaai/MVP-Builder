import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect } from "vitest";
import { loadState } from "@mvpb/core";
import { put } from "./fixtures.js";
import type { World } from "./world.js";

export const REPO = "team-task-tracker";
export const ref = { owner: "alice", name: REPO };

export const GOOD_TITLES = [
  "Create a task: a member adds a task and sees it",
  "Invite a member: an admin sends an invite",
  "admin permissions: only an admin can invite",
  "member permissions: a member cannot invite",
  "Board page accessibility: no serious axe violations",
];

export const state = (w: World) => loadState(w.root);
export const story = (w: World, id: string) => state(w).stories[id]!;

export async function nextJson(w: World) {
  await w.run("next", "--json");
  return JSON.parse(w.last()) as { kind: string; step?: string; storyId?: string; role?: string; reason?: string };
}

export const work = (w: World, id: string, extra: Record<string, string> = {}) =>
  w.commit(REPO, { [`apps/api/src/${id.toLowerCase()}.ts`]: `export const ${id.replace(/\W/g, "_")} = 1;\n`, ...extra }, `${id}: implement`);

/** Commit, finish and merge a story that is already started, with a green CI. */
export async function build(w: World, id: string, extra: Record<string, string> = {}) {
  work(w, id, extra);
  await w.run("done", id);
  const pr = (await w.provider.findOpenPullRequest(ref, story(w, id).branch!))!;
  if (!pr) throw new Error(`${id} has no open PR after done. CLI said:\n${w.all().slice(-1500)}`);
  await w.provider.postStatus(ref, pr.headSha, "success", "checks");
  await w.run("done", id);
  expect(story(w, id).status).toBe("merged");
}

export async function finish(w: World, id: string, extra: Record<string, string> = {}) {
  expect((await nextJson(w)).storyId).toBe(id);
  await build(w, id, extra);
}

export async function wave(w: World, n: number) {
  const excluded = Object.values(state(w).stories)
    .filter((s) => s.wave === n && !["merged", "descoped", "removed", "split"].includes(s.status))
    .map((s) => s.id);
  put(w.root, `${w.base()}/reviews/review-wave-${n}.json`, { checkpoint: "wave", verdict: "pass", summary: `Wave ${n} reviewed.`, excludedStories: excluded });
  await w.run("done", "wave-review", "--wave", String(n));
}

/**
 * The whole build up to the handover step: stories merged, waves reviewed, final tests written and
 * passed, final review passed. Options add the situations the handover report must describe.
 */
export async function reachHandover(w: World, opts: { descopeS3?: boolean; integrityOnS2?: boolean } = {}) {
  await w.reachBuild();
  await finish(w, "S-001");
  await wave(w, 0);

  if (opts.integrityOnS2) {
    expect((await nextJson(w)).storyId).toBe("S-002");
    execFileSync("git", ["-C", join(w.root, REPO), "rm", "-q", "apps/api/test/auth.test.ts"]);
    work(w, "S-002");
    await w.run("done", "S-002"); // stops at the guard: a flag needs a fresh-context review
    const id = "test-file-deleted:team-task-tracker/apps/api/test/auth.test.ts";
    put(w.root, ".mvpb/integrity/S-002.review.json", {
      checkpoint: "story", storyId: "S-002", summary: "The auth tests moved into the shared suite.",
      decisions: [{ flag: id, accepted: true, reason: "The auth tests moved into the shared suite in this story." }],
    });
    await w.run("done", "S-002");
    const pr = (await w.provider.findOpenPullRequest(ref, story(w, "S-002").branch!))!;
    await w.provider.postStatus(ref, pr.headSha, "success", "checks");
    await w.run("done", "S-002");
    expect(story(w, "S-002").status).toBe("merged");
  } else {
    await finish(w, "S-002");
  }

  if (opts.descopeS3) await w.run("descope", "S-003");
  else await finish(w, "S-003");
  await wave(w, 1);

  expect(await nextJson(w)).toMatchObject({ step: "final-testing", role: "cli" });
  await w.run("test", "start");
  const testStory = state(w).finalTests!.storyId;
  await nextJson(w);
  await build(w, testStory, { "apps/web/e2e/final.spec.ts": "// tests\n" });
  w.ci.e2eTitles = opts.descopeS3
    ? ["Create a task: a member adds a task", "admin permissions: x", "member permissions: y", "Board page accessibility: z"]
    : GOOD_TITLES;
  await w.run("test", "final");
  await w.run("done", "final-testing");
  expect(state(w).step).toBe("final-review");

  put(w.root, `${w.base()}/reviews/review-final.json`, {
    checkpoint: "final", verdict: "pass", summary: "The MVP matches the brief.", findings: [],
    traceability: [
      { requirementId: "R1", status: "covered" },
      { requirementId: "R2", status: opts.descopeS3 ? "descoped" : "covered" },
    ],
  });
  await w.run("done", "final-review");
  expect(state(w).step).toBe("handover");
  w.lines.length = 0;
}
