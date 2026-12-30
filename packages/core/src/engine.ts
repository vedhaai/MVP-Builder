import { progressPercent } from "./progress.js";
import { STEPS, type State, type Story, type StepName } from "./schemas.js";
import { loadState, removeStrayTemp, saveState } from "./state.js";
import { ActionLog } from "./actions.js";
import { STEP_DEFS, approvalFiles, baseDir } from "./steps.js";

const relTo = (path: string, base: string): string => (path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path);
import { MAX_REVIEW_ROUNDS } from "./review.js";
import type { PlannedStory } from "./schemas.js";
import { addStories, importPlan } from "./replan.js";
import { parseSpec, schemaHint } from "./spec.js";
import { parseStories } from "./stories.js";
import { doneStory, nextInBuild } from "./buildFlow.js";
import type { DoneResult, NextResult, Ports } from "./engineTypes.js";

export * from "./engineTypes.js";
import { escalate, finishFinalReview, finishFinalTesting, finishPlanReview, finishWaveReview, nextInFinalTesting, type FlowCtx } from "./reviewFlow.js";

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

  private flow(): FlowCtx {
    return { ports: this.ports, save: (s) => this.save(s) };
  }

  /** Decide the next step. Hands out a story by marking it in_progress. */
  next(): NextResult {
    const state = this.state;
    if (state.completed) return { kind: "complete" };
    if (state.pauseReason && state.escalation) {
      return { kind: "paused", reason: state.pauseReason };
    }
    if (state.step === "final-testing") return nextInFinalTesting(this.flow(), state);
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
    return nextInBuild(this.flow(), state, () => this.next());
  }

  /** `target` is a step name, a story ID, or "wave-review". */
  async done(target: string, opts: { wave?: number } = {}): Promise<DoneResult> {
    const state = this.state;

    if (state.escalation && state.pauseReason && !/^S-\d+$/.test(target)) {
      return { ok: false, reason: state.pauseReason };
    }
    if (/^S-\d+$/.test(target)) return doneStory(this.flow(), state, target);

    if (target === "wave-review") {
      const w = opts.wave;
      if (w === undefined) return { ok: false, reason: "wave-review needs --wave <n>" };
      return finishWaveReview(this.flow(), state, w);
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
    if (state.step === "final-testing") return finishFinalTesting(this.flow(), state);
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

    if (state.step === "plan-review") return finishPlanReview(this.flow(), state, base);
    if (state.step === "final-review") {
      const verdict = (JSON.parse(this.ports.readFile?.(`${base}/reviews/review-final.json`) ?? "{}") as { verdict?: string }).verdict;
      if (verdict === "fail") return finishFinalReview(this.flow(), state, base);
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
      escalate(state, "final-testing", `Final testing failed ${round} times.`);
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
      files: this.fileHashes(required.filter((f) => this.ports.fileExists(f)), baseDir(state)),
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

  /**
   * Approvals whose files were edited after the user approved them (a design the agent changed later).
   * `mvpb approve` shows these and lets the user accept the new version.
   */
  staleApprovals(): { step: StepName; files: string[]; changed: string[] }[] {
    const state = this.state;
    if (!this.ports.hashFiles) return [];
    const out: { step: StepName; files: string[]; changed: string[] }[] = [];
    for (const [step, rec] of Object.entries(state.approvals)) {
      const files = this.approvalList(step as StepName, state).filter((f) => this.ports.fileExists(f));
      if (files.length && this.ports.hashFiles(files, baseDir(state)) !== rec.hash) {
        out.push({ step: step as StepName, files, changed: this.changedFiles(files, rec, baseDir(state)) });
      }
    }
    return out;
  }

  /** The user accepts the files as they are now: record the new hash. The caller must have confirmed with a human. */
  reapprove(step: StepName): void {
    const state = structuredClone(this.state);
    if (!state.approvals[step]) throw new Error(`${step} was never approved`);
    const files = this.approvalList(step, state).filter((f) => this.ports.fileExists(f));
    state.approvals[step] = { hash: this.ports.hashFiles?.(files, baseDir(state)) ?? "", at: new Date().toISOString(), files: this.fileHashes(files, baseDir(state)) };
    this.save(state);
  }

  /** One hash per file (keyed relative to the base folder), so a later change can name the file that changed. */
  private fileHashes(files: string[], base: string): Record<string, string> | undefined {
    if (!this.ports.hashFiles) return undefined;
    return Object.fromEntries(files.map((f) => [relTo(f, base), this.ports.hashFiles!([f], base)]));
  }

  /** The approved files whose content differs from what was approved (all of them for an approval recorded without per-file hashes). */
  private changedFiles(files: string[], rec: { files?: Record<string, string> | undefined }, base: string): string[] {
    const was = rec.files;
    if (!was || !this.ports.hashFiles) return files;
    const changed = files.filter((f) => was[relTo(f, base)] !== this.ports.hashFiles!([f], base));
    return changed.length ? changed : files;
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
          issues.push(`${step}: approved files changed after approval (${this.changedFiles(files, rec, baseDir(state)).join(", ")}). The user accepts the new version with: mvpb approve`);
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
