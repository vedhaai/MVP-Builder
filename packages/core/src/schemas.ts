import { z } from "zod";

export const STEPS = [
  "intake",
  "plan",
  "approve",
  "setup",
  "design",
  // the reviewer sees the design before the user does
  "plan-review",
  "design-approve",
  "publish-design",
  "stories",
  "board-sync",
  "build",
  "wave-review",
  "final-testing",
  "final-review",
  "handover",
] as const;
export const StepName = z.enum(STEPS);
export type StepName = z.infer<typeof StepName>;

export const StoryStatus = z.enum([
  "todo",
  "in_progress",
  "merged",
  "in_review",
  "blocked",
  "descoped",
  "removed",
  "split",
]);
export type StoryStatus = z.infer<typeof StoryStatus>;

export const Story = z.object({
  id: z.string().regex(/^S-\d{3,}$/),
  title: z.string().min(1),
  acceptance: z.array(z.string()).default([]),
  dependsOn: z.array(z.string()).default([]),
  repos: z.array(z.string()).default([]),
  points: z.number().int().min(0),
  wave: z.number().int().min(0),
  requirements: z.array(z.string()).default([]),
  status: StoryStatus.default("todo"),
  attempts: z.number().int().min(0).default(0),
  externalId: z.string().optional(),
  externalUrl: z.string().optional(),
  branch: z.string().optional(),
  prId: z.string().optional(),
  baselineSha: z.string().optional(),
  note: z.string().optional(),
  splitFrom: z.string().optional(),
  replacedBy: z.array(z.string()).default([]),
  /** Per repo role: main at story start, and the PR once opened. */
  repoState: z
    .record(
      z.string(),
      z.object({
        baselineSha: z.string(),
        prNumber: z.number().int().optional(),
        prUrl: z.string().optional(),
        headSha: z.string().optional(),
      }),
    )
    .default({}),
  /** Test-integrity flags raised for this story and the reviewer's decision on each. */
  integrity: z
    .object({
      flags: z.array(z.object({ id: z.string(), kind: z.string(), path: z.string(), detail: z.string() })),
      decisions: z.array(z.object({ flag: z.string(), accepted: z.boolean(), reason: z.string() })),
    })
    .optional(),
});
export type Story = z.infer<typeof Story>;

/** Planner output: temporary keys only, never CLI IDs. */
export const PlannedStory = z.object({
  key: z.string().min(1),
  title: z.string().min(1),
  acceptance: z.array(z.string()).default([]),
  /** temporary keys of planned stories, or existing CLI IDs */
  dependsOn: z.array(z.string()).default([]),
  repos: z.array(z.string()).default([]),
  points: z.number().int().min(0),
  wave: z.number().int().min(0),
  requirements: z.array(z.string()).default([]),
});
export type PlannedStory = z.infer<typeof PlannedStory>;

export const ReplanOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("keep"), id: z.string() }),
  z.object({
    op: z.literal("modify"),
    id: z.string(),
    // explicit optionals: zod defaults would otherwise overwrite untouched fields
    changes: z.object({
      title: z.string().min(1).optional(),
      acceptance: z.array(z.string()).optional(),
      dependsOn: z.array(z.string()).optional(),
      repos: z.array(z.string()).optional(),
      points: z.number().int().min(0).optional(),
      wave: z.number().int().min(0).optional(),
      requirements: z.array(z.string()).optional(),
    }),
  }),
  z.object({ op: z.literal("split"), id: z.string(), into: z.array(PlannedStory).min(2) }),
  z.object({ op: z.literal("add"), story: PlannedStory }),
  z.object({ op: z.literal("remove"), id: z.string(), reason: z.string().min(1) }),
]);
export type ReplanOp = z.infer<typeof ReplanOp>;

export const State = z.object({
  version: z.literal(1),
  buildId: z.string().min(1),
  step: StepName,
  setup: z.record(z.string(), z.unknown()).default({}),
  stories: z.record(z.string(), Story).default({}),
  nextStoryNumber: z.number().int().min(1).default(1),
  wavesReviewed: z.array(z.number().int()).default([]),
  finalReviewPassed: z.boolean().default(false),
  completed: z.boolean().default(false),
  approvals: z.record(z.string(), z.object({ hash: z.string(), at: z.string(), files: z.record(z.string(), z.string()).optional() })).default({}),
  /** A review failed MAX rounds: the build is paused on this checkpoint until the user decides. */
  escalation: z.object({ checkpoint: z.string() }).optional(),
  /** The story the tester works on to write the final end-to-end tests. */
  finalTests: z.object({ storyId: z.string() }).optional(),
  /** The CLI's last final-testing run: the hash proves the report on disk is the one it wrote. */
  finalTesting: z.object({ hash: z.string(), ok: z.boolean(), at: z.string() }).optional(),
  /** Failed review rounds per checkpoint (at most 3, then the user decides). */
  reviewRounds: z.record(z.string(), z.number().int()).default({}),
  /** Times the user accepted a failed review or asked for another attempt, with their reason. */
  reviewDecisions: z
    .array(z.object({ checkpoint: z.string(), action: z.enum(["override", "retry"]), note: z.string(), at: z.string() }))
    .default([]),
  pauseReason: z.string().optional(),
});
export type State = z.infer<typeof State>;

export const ActionEntry = z.object({
  key: z.string().min(1),
  resultId: z.string(),
  at: z.string(),
});
export type ActionEntry = z.infer<typeof ActionEntry>;
