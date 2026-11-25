import { z } from "zod";

export const MAX_REVIEW_ROUNDS = 3;

export const Review = z.object({
  checkpoint: z.enum(["plan", "wave", "final"]),
  verdict: z.enum(["pass", "pass_with_notes", "fail"]),
  summary: z.string().min(1),
  findings: z
    .array(
      z.object({
        severity: z.enum(["blocker", "major", "minor"]),
        requirementId: z.string().optional(),
        /** The story the finding is about, so the fix story lands in the right repo. */
        storyId: z.string().optional(),
        message: z.string().min(1),
      }),
    )
    .default([]),
  /** Every requirement, with where it is specified, built and tested. */
  traceability: z
    .array(
      z.object({
        requirementId: z.string(),
        status: z.enum(["covered", "missing", "descoped"]),
        specs: z.array(z.string()).default([]),
        stories: z.array(z.string()).default([]),
        tests: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  /** Wave review: blocked stories (and what waits on them) left out of this wave. */
  excludedStories: z.array(z.string()).default([]),
  /** Scope nobody asked for. */
  unrequestedScope: z.array(z.string()).default([]),
  /** One written decision per test-integrity flag the CLI raised (build checkpoints). */
  integrityDecisions: z
    .array(z.object({ flag: z.string(), accepted: z.boolean(), reason: z.string().min(1) }))
    .default([]),
});
export type Review = z.infer<typeof Review>;

export function parseReview(
  text: string,
  opts: { checkpoint: Review["checkpoint"]; requirementIds: string[]; measuredCovered?: string[] },
): { review?: Review; errors: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { errors: ["review is not valid JSON"] };
  }
  const r = Review.safeParse(raw);
  if (!r.success) return { errors: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
  const review = r.data;
  const errors: string[] = [];
  if (review.checkpoint !== opts.checkpoint) errors.push(`checkpoint is "${review.checkpoint}", expected "${opts.checkpoint}"`);

  const blocking = review.findings.filter((f) => f.severity !== "minor");
  if (review.verdict === "fail" && blocking.length === 0) errors.push("a failing verdict needs at least one blocker or major finding that says what to fix");
  if (review.verdict !== "fail" && blocking.length > 0) errors.push("blocker or major findings contradict a passing verdict");

  const listed = new Map(review.traceability.map((t) => [t.requirementId, t]));
  for (const id of opts.requirementIds) {
    const t = listed.get(id);
    if (!t) {
      errors.push(`traceability does not list requirement ${id}`);
      continue;
    }
    if (review.verdict !== "fail" && t.status === "missing") errors.push(`requirement ${id} is marked missing but the verdict is not fail`);
    // the CLI's own measurement is authoritative over the reviewer's claim
    if (opts.measuredCovered && t.status === "covered" && !opts.measuredCovered.includes(id)) {
      errors.push(`requirement ${id} is marked covered, but the CLI found no spec scenario for it`);
    }
  }
  return errors.length ? { errors } : { review, errors: [] };
}
