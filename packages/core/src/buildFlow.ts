import { baseDir, STEP_DEFS } from "./steps.js";
import type { State } from "./schemas.js";
import { MAX_ATTEMPTS, type DoneResult, type NextResult } from "./engineTypes.js";
import { SATISFIED, SETTLED, blockedClosure } from "./storyGraph.js";
import type { FlowCtx } from "./reviewFlow.js";

/** Hand out the next wave review, story, or pause during the build step. `again` re-asks the engine after a step change. */
export function nextInBuild(ctx: FlowCtx, state: State, again: () => NextResult): NextResult {
  const stories = Object.values(state.stories);
  const bad = blockedClosure(state);

  // 1. a wave whose stories are all settled (or excluded as blocked) and not yet reviewed
  const waves = [...new Set(stories.filter((s) => s.status !== "removed").map((s) => s.wave))].sort(
    (a, b) => a - b,
  );
  for (const w of waves) {
    if (state.wavesReviewed.includes(w)) continue;
    const inWave = stories.filter((s) => s.wave === w && s.status !== "removed");
    if (inWave.length > 0 && inWave.every((s) => SETTLED.has(s.status) || bad.has(s.id))) {
      const def = STEP_DEFS["wave-review"];
      return {
        kind: "step",
        step: "wave-review",
        role: def.role,
        description: def.description,
        outputs: [`${baseDir(state)}/reviews/review-wave-${w}.json`],
        wave: w,
      };
    }
  }

  // 2. a story that does not depend on a blocked one, in any wave
  const ready = stories
    .filter((s) => s.status === "todo" || s.status === "in_progress" || s.status === "in_review")
    .filter((s) => !bad.has(s.id))
    .filter((s) => s.dependsOn.every((d) => SATISFIED.has(state.stories[d]?.status ?? "removed")))
    .sort(
      (a, b) =>
        // finish what is in flight (and merge what is in review) before starting something new
        Number(b.status !== "todo") - Number(a.status !== "todo") ||
        a.wave - b.wave ||
        a.id.localeCompare(b.id),
    );
  const pick = ready[0];
  if (pick) {
    if (pick.status === "todo") {
      const next = structuredClone(state);
      next.stories[pick.id]!.status = "in_progress";
      delete next.pauseReason;
      ctx.save(next);
    }
    const def = STEP_DEFS.build;
    const waiting = pick.status === "in_review";
    return {
      kind: "step",
      step: "build",
      role: waiting ? "cli" : def.role,
      description: waiting
        ? `${pick.id} is built and checked. Run \`mvpb done ${pick.id}\` to see whether CI is green and merge it.`
        : def.description,
      outputs: [],
      storyId: pick.id,
      wave: pick.wave,
      ...(waiting ? { awaitingMerge: true } : {}),
    };
  }

  // 3. nothing to build: blocked stories hold up final testing
  const blocked = stories.filter((s) => s.status === "blocked").map((s) => s.id);
  if (blocked.length > 0 || stories.some((s) => bad.has(s.id))) {
    const reason = `Blocked stories need a decision: ${blocked.join(", ")}. Use mvpb unblock <id> --note "<guidance>" or mvpb descope <id>.`;
    const next = structuredClone(state);
    next.pauseReason = reason;
    ctx.save(next);
    return { kind: "paused", reason };
  }

  // 4. everything settled and reviewed: move on
  const next = structuredClone(state);
  next.step = "final-testing";
  delete next.pauseReason;
  ctx.save(next);
  return again();
}

/** Measure a story with the CLI's own checks and record the outcome (merged, in review, retry, or blocked). */
export async function doneStory(ctx: FlowCtx, state: State, id: string): Promise<DoneResult> {
  const story = state.stories[id];
  if (!story) return { ok: false, reason: `Unknown story ${id}` };
  const isFinalTests = state.step === "final-testing" && state.finalTests?.storyId === id;
  if (state.step !== "build" && !isFinalTests) return { ok: false, reason: "Not in the build phase" };
  if (story.status !== "in_progress" && story.status !== "in_review") {
    return { ok: false, reason: `${id} is ${story.status}, not in progress` };
  }
  if (!ctx.ports.measure) return { ok: false, reason: "No measurement available" };

  const result = await ctx.ports.measure(story);
  const next = structuredClone(state);
  const s = next.stories[id]!;
  if (result.updates) {
    for (const [k, v] of Object.entries(result.updates)) if (v !== undefined) (s as Record<string, unknown>)[k] = v;
  }

  if (result.status === "waiting") {
    ctx.save(next);
    return { ok: false, reason: result.detail ?? "Not ready yet" };
  }
  if (result.passed) {
    const to = result.status ?? "merged";
    s.status = to;
    delete s.note;
    if (to === "merged") delete next.pauseReason;
    ctx.save(next);
    return { ok: true, next: "build", ...(result.detail ? { note: result.detail } : {}) };
  }
  s.attempts += 1;
  s.note = result.detail;
  if (s.status === "in_review") s.status = "in_progress"; // fix it on the same branch and PR
  if (s.attempts >= MAX_ATTEMPTS) {
    s.status = "blocked";
    next.pauseReason = `${id} blocked after ${MAX_ATTEMPTS} failed attempts`;
  }
  ctx.save(next);
  return { ok: false, reason: result.detail ?? "Checks failed" };
}
