import { z } from "zod";

export const ReportSpec = z.object({
  format: z.enum(["vitest-json", "playwright-json", "junit-xml"]),
  /** Relative to the repo root. */
  path: z.string().min(1),
});
export type ReportSpec = z.infer<typeof ReportSpec>;

export const StepSpec = z.union([
  z.string().min(1).transform((command) => ({ command, reports: [] as ReportSpec[] })),
  z.object({
    command: z.string().min(1),
    /** Run first, for example installing a browser. */
    setup: z.string().min(1).optional(),
    reports: z.array(ReportSpec).default([]),
  }),
]);

/** mvpb.json: the commands the CLI runs to measure a story. Each template ships one. */
export const MvpbConfig = z.object({
  version: z.literal(1),
  /** Local services (for example a database); skipped in CI, which provides its own. */
  services: z.string().min(1).optional(),
  /** Throws away local state (database volumes) and starts services again: a fresh environment. */
  fresh: z.string().min(1).optional(),
  /** Dependency audit; fails the final test run on high-severity findings. */
  audit: z.string().min(1).optional(),
  /** Applies database migrations to the test database (after services start, before lint and tests). */
  migrate: z.string().min(1).optional(),
  env: z.record(z.string(), z.string()).default({}),
  install: z.string().min(1),
  lint: z.string().min(1),
  typecheck: z.string().min(1),
  unit: StepSpec,
  e2e: StepSpec.optional(),
});
export type MvpbConfig = z.infer<typeof MvpbConfig>;

export function parseMvpbConfig(text: string): { config?: MvpbConfig; errors: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { errors: ["mvpb.json is not valid JSON"] };
  }
  const r = MvpbConfig.safeParse(raw);
  return r.success
    ? { config: r.data, errors: [] }
    : { errors: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
}

/** The JSON Schema agents write mvpb.json against (`mvpb schema mvpb`). Input side: commands may be plain strings. */
export const mvpbJsonSchema = () => z.toJSONSchema(MvpbConfig, { io: "input" });
