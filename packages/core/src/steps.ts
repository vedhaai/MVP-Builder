import type { State, StepName } from "./schemas.js";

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
}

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
    outputs: (b) => [`${b}/product-spec.json`],
  },
  plan: {
    step: "plan",
    role: "interviewer",
    description: "Propose the product plan: features, epics outline, phases.",
    outputs: (b) => [`${b}/plan.md`],
  },
  approve: {
    step: "approve",
    role: "user",
    description: "User approves the plan.",
    outputs: none,
  },
  setup: {
    step: "setup",
    role: "cli",
    description: "Setup questions: platform, project and repo, layout, stack.",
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
    description: "User approves the design artifacts.",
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
