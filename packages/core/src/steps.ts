import type { State, StepName } from "./schemas.js";
import { parsePlan, parseSpec } from "./spec.js";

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
  validate?: (read: (path: string) => string | undefined, base: string) => string[];
}

/** Files whose hash is recorded when the user approves; later changes are flagged by verify. */
export const approvalFiles = (step: StepName, base: string): string[] =>
  step === "approve"
    ? [`${base}/requirement.md`, `${base}/product-spec.json`, `${base}/plan.json`]
    : step === "design-approve"
      ? [
          `${base}/architecture.md`,
          `${base}/data-model.md`,
          `${base}/openapi.yaml`,
          `${base}/page-map.md`,
        ]
      : [];

/** Before a repo exists, drafts live in .mvpb/draft; setup moves the base to the spec location. */
export const DRAFT_DIR = ".mvpb/draft";
export const baseDir = (state: State): string => {
  const dir = state.setup["openspecDir"];
  return typeof dir === "string" && dir !== "" ? dir : DRAFT_DIR;
};

const none = () => [];

export const STEP_DEFS: Record<Exclude<StepName, "build" | "wave-review">, StepDef> & {
  build: StepDef;
  "wave-review": StepDef;
} = {
  intake: {
    step: "intake",
    role: "interviewer",
    description: "Read the requirement, ask only what is missing, write the product spec.",
    outputs: (b) => [`${b}/requirement.md`, `${b}/product-spec.json`],
    validate: (read, b) => {
      const errs: string[] = [];
      if (!read(`${b}/requirement.md`)?.trim()) errs.push("requirement.md is empty");
      const text = read(`${b}/product-spec.json`);
      if (text !== undefined) errs.push(...parseSpec(text).errors);
      return errs;
    },
  },
  plan: {
    step: "plan",
    role: "interviewer",
    description: "Propose the product plan: features, epics outline, phases.",
    outputs: (b) => [`${b}/plan.json`],
    validate: (read, b) => {
      const s = read(`${b}/product-spec.json`);
      const p = read(`${b}/plan.json`);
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
      ["platform", "layout", "stack", "openspecDir"].filter((k) => s.setup[k] === undefined),
  },
  design: {
    step: "design",
    role: "designer",
    description: "Write architecture, data model, API contract, page map and specs.",
    outputs: (b) => [
      `${b}/architecture.md`,
      `${b}/data-model.md`,
      `${b}/openapi.yaml`,
      `${b}/page-map.md`,
    ],
  },
  "design-approve": {
    step: "design-approve",
    role: "user",
    description: "The user approves the design by running `mvpb approve` in their own terminal.",
    outputs: none,
  },
  "plan-review": {
    step: "plan-review",
    role: "reviewer",
    description: "Fresh-context review of plan and design against the original requirement.",
    outputs: (b) => [`${b}/reviews/review-plan.json`],
  },
  stories: {
    step: "stories",
    role: "story-planner",
    description: "Split the plan into stories with temporary keys.",
    outputs: (b) => [`${b}/stories.json`],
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
    description: "Write Playwright tests; the CLI runs them.",
    outputs: (b) => [`${b}/reports/test-report.json`],
  },
  "final-review": {
    step: "final-review",
    role: "reviewer",
    description: "Final review with the traceability matrix.",
    outputs: (b) => [`${b}/reviews/review-final.json`],
  },
  handover: {
    step: "handover",
    role: "cli",
    description: "Handover report and local run guide.",
    outputs: (b) => [`${b}/reports/handover.md`],
  },
};
