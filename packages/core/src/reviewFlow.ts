import { STEP_DEFS, baseDir } from "./steps.js";
import { MAX_REVIEW_ROUNDS, parseReview } from "./review.js";
import { addStories } from "./replan.js";
import { fixStoriesFromFindings } from "./stories.js";
import type { State } from "./schemas.js";
import type { DoneResult, NextResult, Ports } from "./engineTypes.js";
import { blockedClosure } from "./storyGraph.js";

/** What the review and final-testing steps need from the Engine: its ports and a way to persist state. */
export interface FlowCtx {
  ports: Ports;
  save(state: State): void;
}

/** A failing review sends the design back (max 3 rounds, then the user decides). */
export function finishPlanReview(ctx: FlowCtx, state: State, base: string): DoneResult {
  const path = `${base}/reviews/review-plan.json`;
  const review = JSON.parse(ctx.ports.readFile!(path) ?? "{}") as {
    verdict: string;
    findings?: { severity: string; message: string }[];
  };
  const next = structuredClone(state);
  if (review.verdict === "fail") {
    const round = (next.reviewRounds["plan"] ?? 0) + 1;
    next.reviewRounds["plan"] = round;
    ctx.ports.moveFile?.(path, `${base}/reviews/review-plan.round-${round}.json`);
    const issues = (review.findings ?? []).filter((f) => f.severity !== "minor").map((f) => `${f.severity}: ${f.message}`);
    if (round >= MAX_REVIEW_ROUNDS) {
      next.escalation = { checkpoint: "plan" };
      next.pauseReason = `Plan review failed ${round} times. The user decides: \`mvpb review retry --note "<guidance>"\` for another attempt, or \`mvpb review override --note "<reason>"\` to accept the design as it is.`;
      ctx.save(next);
      return { ok: false, reason: `${next.pauseReason}\n- ${issues.join("\n- ")}` };
    }
    next.step = "design";
    ctx.save(next);
    return {
      ok: false,
      reason: `Plan review failed (round ${round} of ${MAX_REVIEW_ROUNDS}). Fix the design, then run \`mvpb done design\` and review again:\n- ${issues.join("\n- ")}`,
    };
  }
  next.step = "design-approve";
  ctx.save(next);
  return { ok: true, next: "design-approve" };
}

export function escalate(state: State, checkpoint: string, text: string): string {
  state.escalation = { checkpoint };
  const accept = checkpoint === "final-testing" ? "." : `, or \`mvpb review override --note "<reason>"\` to accept it as it is.`;
  state.pauseReason = `${text} The user decides: \`mvpb review retry --note "<guidance>"\` for another attempt${accept}`;
  return state.pauseReason;
}

/** A wave review: validated, must record blocked stories; a fail sends work back as fix stories. */
export function finishWaveReview(ctx: FlowCtx, state: State, w: number): DoneResult {
  const base = baseDir(state);
  const path = `${base}/reviews/review-wave-${w}.json`;
  if (!ctx.ports.fileExists(path)) return { ok: false, reason: "Missing output", missing: [path] };
  const text = ctx.ports.readFile?.(path);
  let review: ReturnType<typeof parseReview>["review"];
  if (text !== undefined) {
    const parsed = parseReview(text, { checkpoint: "wave", requirementIds: [] });
    if (!parsed.review) return { ok: false, reason: `Invalid output:\n- ${parsed.errors.join("\n- ")}` };
    review = parsed.review;
    const left = [...blockedClosure(state)].filter((id) => state.stories[id]?.wave === w);
    const unlisted = left.filter((id) => !review!.excludedStories.includes(id));
    if (unlisted.length > 0) {
      return {
        ok: false,
        reason: `Invalid output:\n- the review must list the stories left out of this wave because they are blocked or wait on a blocked one: ${unlisted.join(", ")} (excludedStories)`,
      };
    }
  }
  const next = structuredClone(state);
  if (review?.verdict === "fail") {
    const round = (next.reviewRounds[`wave-${w}`] ?? 0) + 1;
    next.reviewRounds[`wave-${w}`] = round;
    ctx.ports.moveFile?.(path, `${base}/reviews/review-wave-${w}.round-${round}.json`);
    const issues = review.findings.filter((f) => f.severity !== "minor").map((f) => `${f.severity}: ${f.message}`);
    if (round >= MAX_REVIEW_ROUNDS) {
      const reason = escalate(next, `wave-${w}`, `Wave ${w} review failed ${round} times.`);
      ctx.save(next);
      return { ok: false, reason: `${reason}\n- ${issues.join("\n- ")}` };
    }
    const planned = fixStoriesFromFindings(review.findings, next.stories, {
      wave: w,
      label: `wave ${w} review, round ${round}`,
      layout: String(next.setup["layout"] ?? "monorepo"),
    });
    const added = addStories(next, planned);
    added.state.wavesReviewed = added.state.wavesReviewed.filter((x) => x !== w);
    ctx.save(added.state);
    return {
      ok: false,
      reason: `Wave ${w} review failed (round ${round} of ${MAX_REVIEW_ROUNDS}). Fix stories were created: ${added.ids.join(", ")}. Run \`mvpb board sync\`, build them, then the wave is reviewed again.\n- ${issues.join("\n- ")}`,
    };
  }
  if (!next.wavesReviewed.includes(w)) next.wavesReviewed.push(w);
  ctx.save(next);
  return { ok: true, next: "build" };
}

/** The final review failed: fix stories go back into the build, and final testing runs again after. */
export function finishFinalReview(ctx: FlowCtx, state: State, base: string): DoneResult {
  const path = `${base}/reviews/review-final.json`;
  const review = JSON.parse(ctx.ports.readFile!(path) ?? "{}") as {
    findings?: { severity: string; message: string; requirementId?: string; storyId?: string }[];
  };
  const next = structuredClone(state);
  const round = (next.reviewRounds["final"] ?? 0) + 1;
  next.reviewRounds["final"] = round;
  ctx.ports.moveFile?.(path, `${base}/reviews/review-final.round-${round}.json`);
  // the readiness report belongs to this round too; the next review writes a fresh one
  if (ctx.ports.fileExists(`${base}/reports/readiness.json`)) ctx.ports.moveFile?.(`${base}/reports/readiness.json`, `${base}/reports/readiness.round-${round}.json`);
  const findings = review.findings ?? [];
  const issues = findings.filter((f) => f.severity !== "minor").map((f) => `${f.severity}: ${f.message}`);
  if (round >= MAX_REVIEW_ROUNDS) {
    const reason = escalate(next, "final", `The final review failed ${round} times.`);
    ctx.save(next);
    return { ok: false, reason: `${reason}\n- ${issues.join("\n- ")}` };
  }
  const finalWave = next.finalTests ? (next.stories[next.finalTests.storyId]?.wave ?? 0) : 0;
  const planned = fixStoriesFromFindings(findings, next.stories, {
    wave: finalWave,
    label: `final review, round ${round}`,
    layout: String(next.setup["layout"] ?? "monorepo"),
  });
  const added = addStories(next, planned);
  added.state.step = "build";
  delete added.state.finalTesting;
  ctx.save(added.state);
  return {
    ok: false,
    reason: `The final review failed (round ${round} of ${MAX_REVIEW_ROUNDS}). Fix stories were created: ${added.ids.join(", ")}. Build them; final testing and the review run again after.\n- ${issues.join("\n- ")}`,
  };
}

/** Final testing is run and measured by the CLI; the agent may not hand-write a passing report. */
export function finishFinalTesting(ctx: FlowCtx, state: State): DoneResult {
  const base = baseDir(state);
  const path = `${base}/reports/test-report.json`;
  const ft = state.finalTesting;
  if (!ft || !ctx.ports.fileExists(path)) {
    return { ok: false, reason: "Final testing is run by the CLI: run `mvpb test final`. It runs the tests on a fresh environment and writes the report." };
  }
  if (!ctx.ports.hashFiles) return { ok: false, reason: "Cannot verify the report here." };
  if (ctx.ports.hashFiles([path], base) !== ft.hash) {
    return { ok: false, reason: "The test report was changed after the CLI wrote it. Run `mvpb test final` again." };
  }
  if (!ft.ok) {
    return { ok: false, reason: "The last final test run failed. Fix what it reported (bug stories were created) and run `mvpb test final` again." };
  }
  const next = structuredClone(state);
  next.step = "final-review";
  ctx.save(next);
  return { ok: true, next: "final-review" };
}

export function nextInFinalTesting(ctx: FlowCtx, state: State): NextResult {
  const def = STEP_DEFS["final-testing"];
  const finalId = state.finalTests?.storyId;
  const story = finalId ? state.stories[finalId] : undefined;
  const cli = (description: string): NextResult => ({ kind: "step", step: "final-testing", role: "cli", description, outputs: [] });
  if (!story) return cli("Run `mvpb test start`: it creates the story in which the tester writes the final end-to-end tests.");
  if (story.status === "blocked") {
    return { kind: "paused", reason: `${story.id} (the final tests) is blocked. Use mvpb unblock ${story.id} --note "<guidance>".` };
  }
  if (story.status !== "merged" && story.status !== "descoped") {
    if (story.status === "todo") {
      const next = structuredClone(state);
      next.stories[story.id]!.status = "in_progress";
      ctx.save(next);
    }
    const waiting = story.status === "in_review";
    return {
      kind: "step",
      step: "build",
      role: waiting ? "cli" : "tester",
      description: waiting
        ? `${story.id} (the final tests) is built and checked. Run \`mvpb done ${story.id}\` to see whether CI is green and merge it.`
        : def.description,
      outputs: [],
      storyId: story.id,
      wave: story.wave,
      ...(waiting ? { awaitingMerge: true } : {}),
    };
  }
  return cli("Run `mvpb test final`: it runs the tests on a fresh environment with the audits and writes test-report.json.");
}
