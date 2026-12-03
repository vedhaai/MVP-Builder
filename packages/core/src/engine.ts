import { progressPercent } from "./progress.js";
import { STEPS, type State, type Story, type StepName } from "./schemas.js";
import { loadState, removeStrayTemp, saveState } from "./state.js";
import { ActionLog } from "./actions.js";
import { STEP_DEFS, approvalFiles, baseDir, type Role } from "./steps.js";
import { MAX_REVIEW_ROUNDS, parseReview } from "./review.js";
import type { PlannedStory } from "./schemas.js";
import { addStories, importPlan } from "./replan.js";
import { parseSpec, schemaHint } from "./spec.js";
import { fixStoriesFromFindings, parseStories } from "./stories.js";

export const MAX_ATTEMPTS = 5;

export interface Measurement {
  /** false is a failed attempt (counts toward the 3). */
  passed: boolean;
  detail?: string;
  /**
   * What a pass means: "merged" (default), "in_review" (PR open, waiting for the provider's
   * check), or "waiting" (nothing failed, but the CLI cannot proceed yet; no attempt is spent).
   */
  status?: "merged" | "in_review" | "waiting";
  /** Story fields the CLI learned (PR numbers, baseline, integrity decisions). */
  updates?: Partial<Story>;
}

/** Everything the engine needs from the outside world. Fakes implement it in tests. */
export interface Ports {
  fileExists(workspaceRelativePath: string): boolean;
  /** Workspace-relative text file, or undefined if missing. */
  readFile?(workspaceRelativePath: string): string | undefined;
  /** Stable hash over the given files' paths and contents. */
  hashFiles?(workspaceRelativePaths: string[], base: string): string;
  /** Files under a workspace-relative directory (relative paths, recursive), or [] if missing. */
  listFiles?(workspaceRelativeDir: string): string[];
  /** Keep a superseded file (for example a failed review) under a new name. */
  moveFile?(from: string, to: string): void;
  /** CLI-run checks for a story. The agent's own claims are never used. */
  measure?(story: Story): Promise<Measurement>;
  /** Provider and git lookups used by verify. */
  itemState?(externalId: string): Promise<string | undefined>;
  branchHead?(repo: string, branch: string): Promise<string | undefined>;
  /** Unexpected changes in the workspace (hand edits, wrong branch). Reported by verify. */
  workspaceIssues?(state: State): Promise<string[]>;
}

export type NextResult =
  | {
      kind: "step";
      step: StepName;
      role: Role;
      description: string;
      outputs: string[];
      storyId?: string;
      wave?: number;
      /** The story is built and checked; it waits for the provider's check and the merge. */
      awaitingMerge?: boolean;
      /** Concrete help for this step (where to start, which command to run). */
      hint?: string;
    }
  | { kind: "paused"; reason: string }
  | { kind: "complete" };

export type DoneResult =
  | { ok: true; next: StepName | "complete"; note?: string }
  | { ok: false; reason: string; missing?: string[] };

const SATISFIED = new Set(["merged", "descoped", "removed", "split"]);
const SETTLED = SATISFIED;

function blockedClosure(state: State): Set<string> {
  // every story that is blocked, or depends (transitively) on a blocked one
  const stories = Object.values(state.stories);
  const bad = new Set(stories.filter((s) => s.status === "blocked").map((s) => s.id));
  let changed = true;
  while (changed) {
    changed = false;
    for (const s of stories) {
      if (bad.has(s.id) || SETTLED.has(s.status)) continue;
      if (s.dependsOn.some((d) => bad.has(d))) {
        bad.add(s.id);
        changed = true;
      }
    }
  }
  return bad;
}

export class Engine {
  constructor(
    readonly root: string,
    readonly ports: Ports,
  ) {}

  get state(): State {
    return loadState(this.root);
  }

  get log(): ActionLog {
    return new ActionLog(this.root);
  }

  private save(state: State): void {
    saveState(this.root, state);
  }

  /** Decide the next step. Hands out a story by marking it in_progress. */
  next(): NextResult {
    const state = this.state;
    if (state.completed) return { kind: "complete" };
    if (state.pauseReason && state.escalation) {
      return { kind: "paused", reason: state.pauseReason };
    }
    if (state.step === "final-testing") return this.nextInFinalTesting(state);
    if (state.step !== "build") {
      const def = STEP_DEFS[state.step];
      return {
        kind: "step",
        step: state.step,
        role: def.role,
        description: def.description,
        outputs: def.outputs(baseDir(state)),
        ...(def.hint ? { hint: def.hint } : {}),
      };
    }
    return this.nextInBuild(state);
  }

  private nextInBuild(state: State): NextResult {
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
        this.save(next);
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
      this.save(next);
      return { kind: "paused", reason };
    }

    // 4. everything settled and reviewed: move on
    const next = structuredClone(state);
    next.step = "final-testing";
    delete next.pauseReason;
    this.save(next);
    return this.next();
  }

  /** `target` is a step name, a story ID, or "wave-review". */
  async done(target: string, opts: { wave?: number } = {}): Promise<DoneResult> {
    const state = this.state;

    if (state.escalation && state.pauseReason && !/^S-\d+$/.test(target)) {
      return { ok: false, reason: state.pauseReason };
    }
    if (/^S-\d+$/.test(target)) return this.doneStory(state, target);

    if (target === "wave-review") {
      const w = opts.wave;
      if (w === undefined) return { ok: false, reason: "wave-review needs --wave <n>" };
      return this.finishWaveReview(state, w);
    }

    if (target !== state.step) {
      return { ok: false, reason: `Current step is "${state.step}", not "${target}"` };
    }
    if (state.step === "build") {
      return { ok: false, reason: "Build finishes story by story: mvpb done <story-id>" };
    }
    if (state.step === "approve" || state.step === "design-approve") {
      return {
        ok: false,
        reason: "Approval is given by the user. Ask them to run `mvpb approve` in their own terminal.",
      };
    }
    if (state.step === "publish-design") {
      return { ok: false, reason: "Publishing is done by the CLI: run `mvpb publish`." };
    }
    if (state.step === "board-sync") {
      return { ok: false, reason: "The board is created by the CLI: run `mvpb board sync`." };
    }
    if (state.step === "handover") {
      return { ok: false, reason: "The handover is done by the CLI: run `mvpb handover`. It writes the report and merges the final documentation." };
    }
    if (state.step === "final-testing") return this.finishFinalTesting(state);
    const def = STEP_DEFS[state.step];
    const base = baseDir(state);
    const missing = [
      ...def.outputs(base).filter((p) => !this.ports.fileExists(p)),
      ...(def.requires?.(state) ?? []),
    ];
    if (missing.length > 0) return { ok: false, reason: "Missing outputs", missing };
    if (def.validate && this.ports.readFile) {
      const errors = def.validate(this.io(), base, state);
      if (errors.length > 0) {
        const hint = state.step === "intake" ? schemaHint("product-spec") : state.step === "plan" ? schemaHint("plan") : "";
        return { ok: false, reason: `Invalid output:\n- ${errors.join("\n- ")}${hint ? `\n${hint}` : ""}` };
      }
    }

    if (state.step === "plan-review") return this.finishPlanReview(state, base);
    if (state.step === "final-review") {
      const verdict = (JSON.parse(this.ports.readFile?.(`${base}/reviews/review-final.json`) ?? "{}") as { verdict?: string }).verdict;
      if (verdict === "fail") return this.finishFinalReview(state, base);
    }

    if (state.step === "stories" && this.ports.readFile) {
      // the CLI, not the planner, assigns story IDs
      const spec = parseSpec(this.ports.readFile(`${base}/product-spec.json`) ?? "").spec!;
      const planned = parseStories(this.ports.readFile(`${base}/stories.json`) ?? "", spec, String(state.setup["layout"] ?? "monorepo")).planned!;
      const imported = importPlan(state, planned);
      imported.step = "board-sync";
      this.save(imported);
      return { ok: true, next: "board-sync" };
    }

    const next = structuredClone(state);
    if (state.step === "final-review") next.finalReviewPassed = true;
    const nxt = STEPS[STEPS.indexOf(state.step) + 1]!;
    // wave-review is only entered from inside build
    next.step = nxt;
    this.save(next);
    return { ok: true, next: nxt };
  }

  private io() {
    return {
      read: (p: string) => this.ports.readFile?.(p),
      list: (dir: string) => this.ports.listFiles?.(dir) ?? [],
    };
  }

  /** A failing review sends the design back (max 3 rounds, then the user decides). */
  private finishPlanReview(state: State, base: string): DoneResult {
    const path = `${base}/reviews/review-plan.json`;
    const review = JSON.parse(this.ports.readFile!(path) ?? "{}") as {
      verdict: string;
      findings?: { severity: string; message: string }[];
    };
    const next = structuredClone(state);
    if (review.verdict === "fail") {
      const round = (next.reviewRounds["plan"] ?? 0) + 1;
      next.reviewRounds["plan"] = round;
      this.ports.moveFile?.(path, `${base}/reviews/review-plan.round-${round}.json`);
      const issues = (review.findings ?? []).filter((f) => f.severity !== "minor").map((f) => `${f.severity}: ${f.message}`);
      if (round >= MAX_REVIEW_ROUNDS) {
        next.escalation = { checkpoint: "plan" };
        next.pauseReason = `Plan review failed ${round} times. The user decides: \`mvpb review retry --note "<guidance>"\` for another attempt, or \`mvpb review override --note "<reason>"\` to accept the design as it is.`;
        this.save(next);
        return { ok: false, reason: `${next.pauseReason}\n- ${issues.join("\n- ")}` };
      }
      next.step = "design";
      this.save(next);
      return {
        ok: false,
        reason: `Plan review failed (round ${round} of ${MAX_REVIEW_ROUNDS}). Fix the design, then run \`mvpb done design\` and review again:\n- ${issues.join("\n- ")}`,
      };
    }
    next.step = "design-approve";
    this.save(next);
    return { ok: true, next: "design-approve" };
  }

  /** The user gives guidance and asks for another attempt after a review failed its three rounds. */
  retryReview(note: string): void {
    const state = structuredClone(this.state);
    const cp = state.escalation?.checkpoint;
    if (!cp || !state.pauseReason) throw new Error("There is no escalated review to retry.");
    state.reviewRounds[cp] = 0;
    state.reviewDecisions.push({ checkpoint: cp, action: "retry", note, at: new Date().toISOString() });
    delete state.pauseReason;
    delete state.escalation;
    if (cp === "plan") state.step = "design";
    // a wave, the final tests or the final review simply get asked for again
    this.save(state);
  }

  /**
   * The user accepts the outcome despite the failed reviews. The caller must confirm with a human.
   * Failing final TESTS cannot be overridden: security and critical-path results are not negotiable.
   */
  overrideReview(note: string): void {
    const state = structuredClone(this.state);
    const cp = state.escalation?.checkpoint;
    if (!cp || !state.pauseReason) throw new Error("There is no escalated review to override.");
    if (cp === "final-testing") {
      throw new Error("Failing final tests cannot be overridden. Fix them, descope the story, or use `mvpb review retry` to try again.");
    }
    state.reviewDecisions.push({ checkpoint: cp, action: "override", note, at: new Date().toISOString() });
    delete state.pauseReason;
    delete state.escalation;
    if (cp === "plan") state.step = "design-approve";
    else if (cp.startsWith("wave-")) {
      const w = Number(cp.slice(5));
      if (!state.wavesReviewed.includes(w)) state.wavesReviewed.push(w);
    } else if (cp === "final") {
      state.finalReviewPassed = true;
      state.step = "handover";
    }
    this.save(state);
  }

  private escalate(state: State, checkpoint: string, text: string): string {
    state.escalation = { checkpoint };
    const accept = checkpoint === "final-testing" ? "." : `, or \`mvpb review override --note "<reason>"\` to accept it as it is.`;
    state.pauseReason = `${text} The user decides: \`mvpb review retry --note "<guidance>"\` for another attempt${accept}`;
    return state.pauseReason;
  }

  /** A wave review: validated, must record blocked stories; a fail sends work back as fix stories. */
  private finishWaveReview(state: State, w: number): DoneResult {
    const base = baseDir(state);
    const path = `${base}/reviews/review-wave-${w}.json`;
    if (!this.ports.fileExists(path)) return { ok: false, reason: "Missing output", missing: [path] };
    const text = this.ports.readFile?.(path);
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
      this.ports.moveFile?.(path, `${base}/reviews/review-wave-${w}.round-${round}.json`);
      const issues = review.findings.filter((f) => f.severity !== "minor").map((f) => `${f.severity}: ${f.message}`);
      if (round >= MAX_REVIEW_ROUNDS) {
        const reason = this.escalate(next, `wave-${w}`, `Wave ${w} review failed ${round} times.`);
        this.save(next);
        return { ok: false, reason: `${reason}\n- ${issues.join("\n- ")}` };
      }
      const planned = fixStoriesFromFindings(review.findings, next.stories, {
        wave: w,
        label: `wave ${w} review, round ${round}`,
        layout: String(next.setup["layout"] ?? "monorepo"),
      });
      const added = addStories(next, planned);
      added.state.wavesReviewed = added.state.wavesReviewed.filter((x) => x !== w);
      this.save(added.state);
      return {
        ok: false,
        reason: `Wave ${w} review failed (round ${round} of ${MAX_REVIEW_ROUNDS}). Fix stories were created: ${added.ids.join(", ")}. Run \`mvpb board sync\`, build them, then the wave is reviewed again.\n- ${issues.join("\n- ")}`,
      };
    }
    if (!next.wavesReviewed.includes(w)) next.wavesReviewed.push(w);
    this.save(next);
    return { ok: true, next: "build" };
  }

  /** The final review failed: fix stories go back into the build, and final testing runs again after. */
  private finishFinalReview(state: State, base: string): DoneResult {
    const path = `${base}/reviews/review-final.json`;
    const review = JSON.parse(this.ports.readFile!(path) ?? "{}") as {
      findings?: { severity: string; message: string; requirementId?: string; storyId?: string }[];
    };
    const next = structuredClone(state);
    const round = (next.reviewRounds["final"] ?? 0) + 1;
    next.reviewRounds["final"] = round;
    this.ports.moveFile?.(path, `${base}/reviews/review-final.round-${round}.json`);
    // the readiness report belongs to this round too; the next review writes a fresh one
    if (this.ports.fileExists(`${base}/reports/readiness.json`)) this.ports.moveFile?.(`${base}/reports/readiness.json`, `${base}/reports/readiness.round-${round}.json`);
    const findings = review.findings ?? [];
    const issues = findings.filter((f) => f.severity !== "minor").map((f) => `${f.severity}: ${f.message}`);
    if (round >= MAX_REVIEW_ROUNDS) {
      const reason = this.escalate(next, "final", `The final review failed ${round} times.`);
      this.save(next);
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
    this.save(added.state);
    return {
      ok: false,
      reason: `The final review failed (round ${round} of ${MAX_REVIEW_ROUNDS}). Fix stories were created: ${added.ids.join(", ")}. Build them; final testing and the review run again after.\n- ${issues.join("\n- ")}`,
    };
  }

  /** Final testing is run and measured by the CLI; the agent may not hand-write a passing report. */
  private finishFinalTesting(state: State): DoneResult {
    const base = baseDir(state);
    const path = `${base}/reports/test-report.json`;
    const ft = state.finalTesting;
    if (!ft || !this.ports.fileExists(path)) {
      return { ok: false, reason: "Final testing is run by the CLI: run `mvpb test final`. It runs the tests on a fresh environment and writes the report." };
    }
    if (!this.ports.hashFiles) return { ok: false, reason: "Cannot verify the report here." };
    if (this.ports.hashFiles([path], base) !== ft.hash) {
      return { ok: false, reason: "The test report was changed after the CLI wrote it. Run `mvpb test final` again." };
    }
    if (!ft.ok) {
      return { ok: false, reason: "The last final test run failed. Fix what it reported (bug stories were created) and run `mvpb test final` again." };
    }
    const next = structuredClone(state);
    next.step = "final-review";
    this.save(next);
    return { ok: true, next: "final-review" };
  }

  private nextInFinalTesting(state: State): NextResult {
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
        this.save(next);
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

  /** The tester story: end-to-end tests for every spec scenario. Its wave is not reviewed separately. */
  createFinalTestStory(planned: PlannedStory): string {
    const added = addStories(this.state, [planned]);
    const id = added.ids[0]!;
    added.state.finalTests = { storyId: id };
    if (!added.state.wavesReviewed.includes(planned.wave)) added.state.wavesReviewed.push(planned.wave);
    this.save(added.state);
    return id;
  }

  /** Record the CLI final test run (the hash ties the report on disk to this run). */
  recordFinalTesting(r: { hash: string; ok: boolean }): void {
    const state = structuredClone(this.state);
    state.finalTesting = { hash: r.hash, ok: r.ok, at: new Date().toISOString() };
    this.save(state);
  }

  /**
   * Final testing found problems: they become bug stories, linked to the original stories, and the
   * build resumes. After three rounds the user decides. Returns the new story IDs, or escalated.
   */
  addBugStories(planned: PlannedStory[]): { ids: string[]; escalated: boolean } {
    const state = structuredClone(this.state);
    const round = (state.reviewRounds["final-testing"] ?? 0) + 1;
    state.reviewRounds["final-testing"] = round;
    if (round >= MAX_REVIEW_ROUNDS) {
      this.escalate(state, "final-testing", `Final testing failed ${round} times.`);
      this.save(state);
      return { ids: [], escalated: true };
    }
    const added = addStories(state, planned);
    added.state.step = "build";
    this.save(added.state);
    return { ids: added.ids, escalated: false };
  }

  /**
   * The provider or network is down and retries are used up: say why and stop, losing nothing.
   * No attempt is spent; the next command that works clears it.
   */
  pauseFor(reason: string): void {
    const state = structuredClone(this.state);
    state.pauseReason = reason;
    this.save(state);
  }

  /** Clear a pause whose reason starts with the given prefix (a provider outage that is over). */
  clearPause(prefix: string): void {
    const state = this.state;
    if (state.pauseReason?.startsWith(prefix)) {
      const next = structuredClone(state);
      delete next.pauseReason;
      this.save(next);
    }
  }

  /** Merge changes into stories (external item IDs and links, or replan results). */
  updateStories(patch: Record<string, Partial<Story>>): void {
    const state = structuredClone(this.state);
    for (const [id, p] of Object.entries(patch)) {
      const s = state.stories[id];
      if (!s) throw new Error(`Unknown story ${id}`);
      Object.assign(s, p);
    }
    this.save(state);
  }

  /** Replace all stories after a replan was applied (the replan engine returns the new state). */
  replaceStories(next: State): void {
    const state = structuredClone(this.state);
    state.stories = next.stories;
    state.nextStoryNumber = next.nextStoryNumber;
    this.save(state);
  }

  /** The build is finished: everything is reviewed, tested, handed over and merged. */
  completeBuild(): void {
    const state = structuredClone(this.state);
    if (state.step !== "handover") throw new Error(`Current step is "${state.step}", not "handover"`);
    state.completed = true;
    state.finalReviewPassed = true;
    this.save(state);
  }

  /** Finish a step the CLI itself performed (for example publish-design). */
  completeCliStep(step: StepName): void {
    const state = structuredClone(this.state);
    if (state.step !== step) throw new Error(`Current step is "${state.step}", not "${step}"`);
    state.step = STEPS[STEPS.indexOf(step) + 1]!;
    this.save(state);
  }

  private approvalList(step: StepName, state: State): string[] {
    const base = baseDir(state);
    const specs = step === "design-approve" ? (this.ports.listFiles?.(`${base}/specs`) ?? []).map((f) => `${base}/specs/${f}`) : [];
    return approvalFiles(step, base, specs.sort());
  }

  private async doneStory(state: State, id: string): Promise<DoneResult> {
    const story = state.stories[id];
    if (!story) return { ok: false, reason: `Unknown story ${id}` };
    const isFinalTests = state.step === "final-testing" && state.finalTests?.storyId === id;
    if (state.step !== "build" && !isFinalTests) return { ok: false, reason: "Not in the build phase" };
    if (story.status !== "in_progress" && story.status !== "in_review") {
      return { ok: false, reason: `${id} is ${story.status}, not in progress` };
    }
    if (!this.ports.measure) return { ok: false, reason: "No measurement available" };

    const result = await this.ports.measure(story);
    const next = structuredClone(state);
    const s = next.stories[id]!;
    if (result.updates) {
      for (const [k, v] of Object.entries(result.updates)) if (v !== undefined) (s as Record<string, unknown>)[k] = v;
    }

    if (result.status === "waiting") {
      this.save(next);
      return { ok: false, reason: result.detail ?? "Not ready yet" };
    }
    if (result.passed) {
      const to = result.status ?? "merged";
      s.status = to;
      delete s.note;
      if (to === "merged") delete next.pauseReason;
      this.save(next);
      return { ok: true, next: "build", ...(result.detail ? { note: result.detail } : {}) };
    }
    s.attempts += 1;
    s.note = result.detail;
    if (s.status === "in_review") s.status = "in_progress"; // fix it on the same branch and PR
    if (s.attempts >= MAX_ATTEMPTS) {
      s.status = "blocked";
      next.pauseReason = `${id} blocked after ${MAX_ATTEMPTS} failed attempts`;
    }
    this.save(next);
    return { ok: false, reason: result.detail ?? "Checks failed" };
  }

  /**
   * Record the user's approval of the plan or design and advance. The caller (the CLI)
   * must have confirmed with a human; the hash lets verify detect later edits.
   */
  approve(): DoneResult {
    const state = this.state;
    if (state.step !== "approve" && state.step !== "design-approve") {
      return { ok: false, reason: `Nothing to approve at step "${state.step}"` };
    }
    const files = this.approvalList(state.step, state);
    const overridden = state.reviewDecisions.some((d) => d.action === "override");
    // an overridden review leaves no passing review file; the override itself is the record
    const required = state.step === "design-approve" && overridden ? files.filter((f) => !f.endsWith("review-plan.json")) : files;
    const missing = required.filter((p) => !this.ports.fileExists(p));
    if (missing.length > 0) return { ok: false, reason: "Missing files", missing };
    const next = structuredClone(state);
    next.approvals[state.step] = {
      hash: this.ports.hashFiles?.(required.filter((f) => this.ports.fileExists(f)), baseDir(state)) ?? "",
      at: new Date().toISOString(),
    };
    const nxt = STEPS[STEPS.indexOf(state.step) + 1]!;
    next.step = nxt;
    this.save(next);
    return { ok: true, next: nxt };
  }

  /** Record setup answers or results. Keys are merged into state.setup. */
  updateSetup(patch: Record<string, unknown>): void {
    const state = structuredClone(this.state);
    state.setup = { ...state.setup, ...patch };
    this.save(state);
  }

  /** What the user is about to approve (file list for display). */
  approvalTarget(): { step: StepName; files: string[] } | undefined {
    const s = this.state;
    return s.step === "approve" || s.step === "design-approve"
      ? { step: s.step, files: this.approvalList(s.step, s) }
      : undefined;
  }

  /** Retry a blocked story with the user's guidance; the attempt counter resets. */
  unblock(id: string, note: string): void {
    const state = structuredClone(this.state);
    const s = state.stories[id];
    if (!s || s.status !== "blocked") throw new Error(`${id} is not blocked`);
    s.status = "in_progress";
    s.attempts = 0;
    s.note = note;
    delete state.pauseReason;
    this.save(state);
  }

  /** Remove a story from scope. Never deleted; the traceability matrix marks it. */
  descope(id: string): void {
    const state = structuredClone(this.state);
    const s = state.stories[id];
    if (!s) throw new Error(`Unknown story ${id}`);
    if (s.status === "merged") throw new Error(`${id} is merged and cannot be descoped`);
    s.status = "descoped";
    s.note = "descoped by user";
    delete state.pauseReason;
    this.save(state);
  }

  status() {
    const state = this.state;
    const stories = Object.values(state.stories);
    return {
      buildId: state.buildId,
      step: state.step,
      percent: progressPercent(state),
      current: stories.filter((s) => s.status === "in_progress").map((s) => s.id),
      blocked: stories.filter((s) => s.status === "blocked").map((s) => s.id),
      pauseReason: state.pauseReason,
      completed: state.completed,
    };
  }

  /** Reconcile state against reality. Runs before every `next`. */
  async verify(): Promise<{ ok: boolean; issues: string[]; repaired: string[] }> {
    const issues: string[] = [];
    const repaired: string[] = [];
    if (this.log.repair()) repaired.push("removed torn line from actions.jsonl");
    const stray = removeStrayTemp(this.root);
    if (stray.length) repaired.push(`removed ${stray.length} unfinished state write(s) left by a crash`);

    const state = this.state;
    if (this.ports.hashFiles) {
      for (const [step, rec] of Object.entries(state.approvals)) {
        const files = this.approvalList(step as StepName, state).filter((f) => this.ports.fileExists(f));
        if (files.length && this.ports.hashFiles(files, baseDir(state)) !== rec.hash) {
          issues.push(`${step}: approved files changed after approval (${files.join(", ")})`);
        }
      }
    }
    for (const s of Object.values(state.stories)) {
      if (["removed", "descoped", "split"].includes(s.status)) continue;
      if (s.externalId && this.ports.itemState) {
        if ((await this.ports.itemState(s.externalId)) === undefined) {
          issues.push(`${s.id}: board item ${s.externalId} not found`);
        }
      }
      if (s.branch && s.status === "in_progress" && this.ports.branchHead) {
        for (const repo of s.repos) {
          if ((await this.ports.branchHead(repo, s.branch)) === undefined) {
            issues.push(`${s.id}: branch ${s.branch} missing in ${repo}`);
          }
        }
      }
    }
    if (this.ports.workspaceIssues) issues.push(...(await this.ports.workspaceIssues(state)));
    return { ok: issues.length === 0, issues, repaired };
  }
}
