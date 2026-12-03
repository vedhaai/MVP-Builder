import { checkDesign, type DesignIO } from "./design.js";
import { parseReview } from "./review.js";
import { NONE } from "./setup.js";
import { parseReadiness } from "./readiness.js";
import { fullProfile, missingProductionFiles, type RepoDirs } from "./production.js";
import type { State, StepName } from "./schemas.js";
import { parsePlan, parseSpec } from "./spec.js";
import { parseStories } from "./stories.js";

export type Role =
  | "interviewer"
  | "designer"
  | "story-planner"
  | "coder"
  | "reviewer"
  | "tester"
  | "supervisor"
  | "user"
  | "cli";

export interface StepDef {
  step: StepName;
  role: Role;
  description: string;
  /** Workspace-relative files the step must produce (validated by the CLI). */
  outputs: (base: string) => string[];
  /** Extra checks on state; returns what is missing. */
  requires?: (state: State) => string[];
  /** Content checks on the outputs (schema, cross-references). Returns error messages. */
  validate?: (io: DesignIO, base: string, state: State) => string[];
  /** Short, concrete help handed out with the step and repeated when its check fails. */
  hint?: string;
}

export const DESIGN_FILES = ["architecture.md", "data-model.md", "openapi.yaml", "page-map.md", "design-system.md"] as const;

/** Files whose hash is recorded when the user approves; later changes are flagged by verify. */
export const approvalFiles = (step: StepName, base: string, extra: string[] = []): string[] =>
  step === "approve"
    ? [`${base}/requirement.md`, `${base}/product-spec.json`, `${base}/plan.json`]
    : step === "design-approve"
      ? [...DESIGN_FILES.map((f) => `${base}/${f}`), `${base}/reviews/review-plan.json`, ...extra]
      : [];

/** Before a repo exists, drafts live in .mvpb/draft; setup moves the base to the spec location. */
export const DRAFT_DIR = ".mvpb/draft";
export const baseDir = (state: State): string => {
  const dir = state.setup["openspecDir"];
  return typeof dir === "string" && dir !== "" ? dir : DRAFT_DIR;
};

const none = () => [];

function specOf(io: DesignIO, base: string) {
  const text = io.read(`${base}/product-spec.json`);
  return text === undefined ? undefined : parseSpec(text).spec;
}

export const STEP_DEFS: Record<Exclude<StepName, "build" | "wave-review">, StepDef> & {
  build: StepDef;
  "wave-review": StepDef;
} = {
  intake: {
    step: "intake",
    role: "interviewer",
    description: "Read the requirement, ask only what is missing, write the product spec.",
    outputs: (b) => [`${b}/requirement.md`, `${b}/product-spec.json`],
    hint: `Start product-spec.json from \`mvpb schema product-spec --example\` and edit it. Create the files with your file tool, never a shell redirect. Then run \`mvpb done intake\`; it is the only thing that says whether the files are valid.`,
    validate: (io, b) => {
      const errs: string[] = [];
      if (!io.read(`${b}/requirement.md`)?.trim()) errs.push("requirement.md is empty");
      const text = io.read(`${b}/product-spec.json`);
      if (text !== undefined) errs.push(...parseSpec(text).errors);
      return errs;
    },
  },
  plan: {
    step: "plan",
    role: "interviewer",
    description: "Propose the product plan: features, epics outline, phases.",
    outputs: (b) => [`${b}/plan.json`],
    hint: `Start plan.json from \`mvpb schema plan --example\` and edit it. Every requirement ID in product-spec.json must be covered by a feature. Then run \`mvpb done plan\`.`,
    validate: (io, b) => {
      const s = io.read(`${b}/product-spec.json`);
      const p = io.read(`${b}/plan.json`);
      if (s === undefined || p === undefined) return [];
      const spec = parseSpec(s).spec;
      return spec ? parsePlan(p, spec).errors : ["product-spec.json is invalid"];
    },
  },
  approve: {
    step: "approve",
    role: "user",
    description: "The user approves the plan by running `mvpb approve` in their own terminal.",
    outputs: none,
  },
  setup: {
    step: "setup",
    role: "cli",
    description: "Ask the setup questions with `mvpb setup next`, record answers with `mvpb setup answer`, then `mvpb setup apply`.",
    outputs: none,
    requires: (s) =>
      ["platform", "layout", "frontend", "backend", "database", "openspecDir"].filter((k) => s.setup[k] === undefined),
  },
  design: {
    step: "design",
    role: "designer",
    description: "Write architecture, data model, API contract, page map and specs/*.md with WHEN/THEN scenarios.",
    outputs: (b) => DESIGN_FILES.map((f) => `${b}/${f}`),
    validate: (io, b, state) => {
      const spec = specOf(io, b);
      return spec ? checkDesign(spec, io, b, { staticSite: state.setup["backend"] === NONE }).errors : ["product-spec.json is invalid"];
    },
  },
  "plan-review": {
    step: "plan-review",
    role: "reviewer",
    description: "Fresh-context review of the plan and design against the original requirement.",
    outputs: (b) => [`${b}/reviews/review-plan.json`],
    validate: (io, b) => {
      const spec = specOf(io, b);
      const text = io.read(`${b}/reviews/review-plan.json`);
      if (!spec || text === undefined) return [];
      return parseReview(text, {
        checkpoint: "plan",
        requirementIds: spec.requirements.map((r) => r.id),
        measuredCovered: checkDesign(spec, io, b).covered,
      }).errors;
    },
  },
  "design-approve": {
    step: "design-approve",
    role: "user",
    description: "The user approves the design (and reads the reviewer's findings) by running `mvpb approve` in their own terminal.",
    outputs: none,
  },
  "publish-design": {
    step: "publish-design",
    role: "cli",
    description: "Run `mvpb publish`: it puts the approved design on a branch, opens a PR, waits for the required check and merges.",
    outputs: none,
  },
  stories: {
    step: "stories",
    role: "story-planner",
    description: "Split the plan into stories with temporary keys. The CLI assigns the real IDs on import.",
    outputs: (b) => [`${b}/stories.json`],
    validate: (io, b, state) => {
      const spec = specOf(io, b);
      const text = io.read(`${b}/stories.json`);
      if (!spec || text === undefined) return [];
      return parseStories(text, spec, String(state.setup["layout"] ?? "monorepo")).errors;
    },
  },
  "board-sync": {
    step: "board-sync",
    role: "cli",
    description: "Run `mvpb board sync`: it creates the epics, features and stories on the board.",
    outputs: none,
  },
  build: {
    step: "build",
    role: "coder",
    description: "Implement one story on its branch.",
    outputs: none,
  },
  "wave-review": {
    step: "wave-review",
    role: "reviewer",
    description: "Fresh-context review after a wave merges.",
    outputs: none,
  },
  "final-testing": {
    step: "final-testing",
    role: "tester",
    description:
      "Write Playwright tests (one per spec scenario, a role check per user type, an accessibility check per page). The CLI creates the story, runs everything on a fresh environment and writes test-report.json.",
    outputs: (b) => [`${b}/reports/test-report.json`],
  },
  "final-review": {
    step: "final-review",
    role: "reviewer",
    description:
      "Final review against the original requirement and the CLI's traceability matrix (reports/traceability.json). Every requirement is covered by a story and a passing test, or descoped by the user.",
    outputs: (b) => [`${b}/reviews/review-final.json`, `${b}/reports/readiness.json`],
    validate: (io, b, state) => {
      const spec = specOf(io, b);
      const text = io.read(`${b}/reviews/review-final.json`);
      // pre-handover: the files a production app ships must exist before the build can finish
      const fileErrors = missingProductionFiles(
        io,
        (state.setup["repos"] ?? {}) as RepoDirs,
        fullProfile({
          scale: String(state.setup["scale"] ?? ""),
          tenancy: String(state.setup["tenancy"] ?? ""),
          compliance: String(state.setup["compliance"] ?? ""),
          cloud: String(state.setup["cloud"] ?? ""),
        }),
        { staticSite: state.setup["backend"] === NONE },
      ).map((e) => `production file check: ${e}`);
      const readinessText = io.read(`${b}/reports/readiness.json`);
      const readinessErrors = readinessText === undefined ? [] : parseReadiness(readinessText).errors.map((e) => `readiness.json: ${e}`);
      const matrix = io.read(`${b}/reports/traceability.json`);
      if (!spec || text === undefined) return [];
      if (matrix === undefined) return ["reports/traceability.json is missing: run `mvpb test final` first, it writes the matrix"];
      let rows: { requirementId: string; status: string }[] = [];
      try {
        rows = JSON.parse(matrix) as typeof rows;
      } catch {
        return ["reports/traceability.json is not valid JSON"];
      }
      const errors = parseReview(text, {
        checkpoint: "final",
        requirementIds: spec.requirements.map((r) => r.id),
        measuredCovered: rows.filter((r) => r.status === "covered").map((r) => r.requirementId),
      }).errors;
      const verdict = (JSON.parse(text) as { verdict?: string }).verdict;
      const missing = rows.filter((r) => r.status === "missing").map((r) => r.requirementId);
      if (verdict !== "fail" && missing.length > 0) {
        errors.push(`the traceability matrix still has requirements without a passing test (${missing.join(", ")}), so the verdict cannot be a pass`);
      }
      // a requirement the user descoped must be reported as descoped, never as covered
      // a failing review is how problems go back to the coder, so only a pass has to meet the gate
      return verdict === "fail" ? errors : [...errors, ...readinessErrors, ...fileErrors];
    },
  },
  handover: {
    step: "handover",
    role: "cli",
    description: "Handover report and local run guide.",
    outputs: (b) => [`${b}/reports/handover.md`],
  },
};
