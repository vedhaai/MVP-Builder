import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * The test-integrity guard (spec section 11). Compared with the story's baseline (main at story
 * start) it flags anything that could make checks pass without the code being right: deleted or
 * moved tests, fewer test cases, new skip/only/todo markers, weakened test/coverage/lint/CI
 * configuration, and mass snapshot updates. Any flag stops automatic passing; the reviewer must
 * accept each one with a written reason.
 *
 * Pure: it works on file changes the caller collected from git, so it is easy to test.
 */

export type FlagKind =
  | "test-file-deleted"
  | "test-file-moved"
  | "test-count-dropped"
  | "skip-marker-added"
  | "config-changed"
  | "snapshots-updated"
  | "workflow-runs-on-every-push";

export interface IntegrityFlag {
  /** Stable: the same change gives the same ID, so a reviewer's decision keeps matching. */
  id: string;
  kind: FlagKind;
  path: string;
  detail: string;
}

export interface FileChange {
  path: string;
  status: "A" | "M" | "D" | "R";
  /** For renames. */
  oldPath?: string;
  /** Content at the baseline and now (undefined when the file did not exist). */
  before?: string;
  after?: string;
  added: string[];
  removed: string[];
}

export const isTestFile = (p: string): boolean =>
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) ||
  /(^|\/)(__tests__|tests?|e2e)\/[^/]+\.[cm]?[jt]sx?$/.test(p) ||
  /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(p) ||
  /(^|\/)tests?\/(?:[^/]+\/)*(?:test_[^/]+|[^/]+_test|conftest)\.py$/.test(p);

export const isSnapshot = (p: string): boolean => /(^|\/)__snapshots__\//.test(p) || /\.snap$/.test(p);

const CONFIG_PATTERNS: RegExp[] = [
  /(^|\/)mvpb\.json$/,
  /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/,
  /(^|\/)azure-pipelines[^/]*\.ya?ml$/,
  /(^|\/)(vitest|vite|jest|playwright)\.config\.[cm]?[jt]s$/,
  /(^|\/)(jest|vitest)\.setup\.[cm]?[jt]s$/,
  /(^|\/)(eslint\.config\.[cm]?[jt]s|\.eslintrc(\.[a-z]+)?)$/,
  /(^|\/)\.?(nycrc|c8rc)(\.[a-z]+)?$/,
  /(^|\/)tsconfig[^/]*\.json$/,
  /(^|\/)turbo\.json$/,
  /(^|\/)pnpm-workspace\.yaml$/,
  /(^|\/)(pyproject\.toml|pytest\.ini|tox\.ini|setup\.cfg|mypy\.ini|ruff\.toml|\.ruff\.toml|\.coveragerc)$/,
];

/** A workflow that runs on push or pull_request. workflow_dispatch and schedule alone do not count. */
const RUNS_ON_PUSH = /^\s*(?:push|pull_request|pull_request_target)\s*:|^on:\s*(?:\[[^\]]*\b(?:push|pull_request)\b|(?:push|pull_request)\s*$)/m;
/** Cloud or registry sign-in, or any secret other than the automatic GITHUB_TOKEN. */
const NEEDS_CREDENTIALS = /azure\/login|configure-aws-credentials|google-github-actions\/auth|docker\/login-action|secrets\.(?!GITHUB_TOKEN\b)\w+/;

export const isConfigFile = (p: string): boolean => CONFIG_PATTERNS.some((re) => re.test(p));

const SKIP_RE = /\b(?:test|it|describe)\.(?:skip|only|todo|fixme|fails)\b|\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(|\.skip\s*\(|\.only\s*\(|\.todo\s*\(|@pytest\.mark\.(?:skip|skipif|xfail)\b|\bpytest\.(?:skip|xfail)\s*\(|@unittest\.skip/;

/** Number of test cases written in a file (test/it calls, including .each as one). */
export function countTests(text: string | undefined): number {
  if (!text) return 0;
  const python = (text.match(/^[ \t]*(?:async\s+)?def\s+test_\w*/gm) ?? []).length;
  return python + (text.match(/(?:^|[^\w.$])(?:test|it)(?:\.(?:each|concurrent|sequential|skip|only|todo|fixme|fails))*\s*(?:\(|`|\.each)/gm) ?? []).length;
}

const id = (kind: FlagKind, path: string, extra = ""): string =>
  `${kind}:${path}${extra ? `:${createHash("sha1").update(extra).digest("hex").slice(0, 8)}` : ""}`;

/** Lines that loosen what a config enforces. Used only to make the flag's detail useful. */
const WEAKENING = /passWithNoTests|threshold|coverage|exclude|include|testMatch|testIgnore|testRegex|skip|retries|bail|allowOnly|strict|continue-on-error|if:\s*false|\|\|\s*true|--no-verify/i;

function scriptsOf(text: string | undefined): Record<string, string> {
  try {
    return (JSON.parse(text ?? "{}") as { scripts?: Record<string, string> }).scripts ?? {};
  } catch {
    return {};
  }
}
const CHECK_SCRIPT = /^(test|lint|typecheck|build|e2e|check|ci)(:|$)/;

export function analyzeIntegrity(changes: FileChange[]): IntegrityFlag[] {
  const flags: IntegrityFlag[] = [];
  let snapFiles = 0;
  let snapLines = 0;

  for (const c of changes) {
    const wasTest = isTestFile(c.oldPath ?? c.path);
    const isTest = isTestFile(c.path);

    if (c.status === "D" && wasTest) {
      flags.push({ id: id("test-file-deleted", c.path), kind: "test-file-deleted", path: c.path, detail: `Test file deleted (it held ${countTests(c.before)} test cases).` });
    }
    if (c.status === "R" && wasTest) {
      flags.push({ id: id("test-file-moved", c.path), kind: "test-file-moved", path: c.path, detail: `Test file moved or renamed from ${c.oldPath}.` });
    }
    if (c.status === "M" || c.status === "R") {
      if (isTest) {
        const before = countTests(c.before);
        const after = countTests(c.after);
        if (after < before) {
          flags.push({ id: id("test-count-dropped", c.path), kind: "test-count-dropped", path: c.path, detail: `Test cases dropped from ${before} to ${after}.` });
        }
      }
    }
    if (isTest && c.status !== "D") {
      const skips = c.added.filter((l) => SKIP_RE.test(l));
      if (skips.length > 0) {
        flags.push({ id: id("skip-marker-added", c.path, skips.join("\n")), kind: "skip-marker-added", path: c.path, detail: `New skip/only/todo marker: ${skips.map((s) => s.trim()).slice(0, 3).join(" | ")}` });
      }
    }
    if (isSnapshot(c.path)) {
      snapFiles++;
      snapLines += c.added.length + c.removed.length;
    }
    if (isConfigFile(c.path) || isConfigFile(c.oldPath ?? "")) {
      let detail: string | undefined;
      if (/(^|\/)tsconfig[^/]*\.json$/.test(c.path)) {
        // only a loosening of strictness matters for tsconfig
        const strictBefore = /"strict"\s*:\s*true/.test(c.before ?? "");
        const strictAfter = /"strict"\s*:\s*true/.test(c.after ?? "");
        if (c.status === "D" || (strictBefore && !strictAfter)) detail = "TypeScript strict mode was removed.";
      } else if (/pnpm-workspace\.yaml$|turbo\.json$/.test(c.path)) {
        continue; // build plumbing, not a check
      } else {
        const touched = [...c.added, ...c.removed].filter((l) => WEAKENING.test(l)).map((l) => l.trim()).slice(0, 3);
        detail = `${c.status === "A" ? "Added" : c.status === "D" ? "Deleted" : "Changed"} test/CI/lint configuration${touched.length ? `: ${touched.join(" | ")}` : "."}`;
      }
      if (detail) flags.push({ id: id("config-changed", c.path), kind: "config-changed", path: c.path, detail });
    }
    if (/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(c.path) && c.status !== "D" && c.after && RUNS_ON_PUSH.test(c.after) && NEEDS_CREDENTIALS.test(c.after)) {
      flags.push({
        id: id("workflow-runs-on-every-push", c.path),
        kind: "workflow-runs-on-every-push",
        path: c.path,
        detail:
          "This workflow signs in to a cloud or registry, or uses secrets, and runs on push or pull_request. Without those secrets it fails on every branch and PR. Accept only if it is limited to main and skips with a notice when the secrets or variables are missing; otherwise reject: deploy workflows must be workflow_dispatch only.",
      });
    }
    if (/(^|\/)package\.json$/.test(c.path) && c.status !== "A") {
      const before = scriptsOf(c.before);
      const after = scriptsOf(c.after);
      const changed = Object.keys({ ...before, ...after }).filter((k) => CHECK_SCRIPT.test(k) && before[k] !== after[k]);
      const coverage = /"(?:c8|nyc|jest)"\s*:/.test(c.added.join("\n")) && /threshold/i.test(c.added.join("\n"));
      if (changed.length > 0 || coverage) {
        flags.push({
          id: id("config-changed", c.path),
          kind: "config-changed",
          path: c.path,
          detail: `Check scripts changed in package.json: ${changed.map((k) => `${k}: "${before[k] ?? ""}" -> "${after[k] ?? ""}"`).join("; ") || "coverage thresholds"}.`,
        });
      }
    }
  }

  if (snapFiles >= 3 || snapLines >= 40) {
    flags.push({ id: id("snapshots-updated", "snapshots"), kind: "snapshots-updated", path: "snapshots", detail: `Mass snapshot update: ${snapFiles} snapshot files, ${snapLines} lines changed.` });
  }
  return flags.sort((a, b) => a.id.localeCompare(b.id));
}

/** What the fresh-context reviewer writes for a story whose changes raised flags. */
export const IntegrityReview = z.object({
  checkpoint: z.literal("story"),
  storyId: z.string(),
  summary: z.string().min(1),
  decisions: z.array(z.object({ flag: z.string(), accepted: z.boolean(), reason: z.string().min(1) })),
});
export type IntegrityReview = z.infer<typeof IntegrityReview>;

export type IntegrityVerdict =
  | { kind: "clear" }
  /** No usable review yet (missing, malformed, or about a different set of flags). */
  | { kind: "needs-review"; reason: string }
  | { kind: "rejected"; reason: string }
  | { kind: "accepted"; decisions: IntegrityReview["decisions"] };

/** Decide what the guard says, given the flags and the reviewer's file (if any). */
export function judgeIntegrity(flags: IntegrityFlag[], storyId: string, reviewText: string | undefined): IntegrityVerdict {
  if (flags.length === 0) return { kind: "clear" };
  if (reviewText === undefined) return { kind: "needs-review", reason: "A fresh-context reviewer must accept or reject each flag." };
  let raw: unknown;
  try {
    raw = JSON.parse(reviewText);
  } catch {
    return { kind: "needs-review", reason: "The integrity review is not valid JSON." };
  }
  const r = IntegrityReview.safeParse(raw);
  if (!r.success) return { kind: "needs-review", reason: `The integrity review is malformed: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` };
  if (r.data.storyId !== storyId) return { kind: "needs-review", reason: `The review is for ${r.data.storyId}, not ${storyId}.` };
  const want = new Set(flags.map((f) => f.id));
  const have = new Set(r.data.decisions.map((d) => d.flag));
  const missing = [...want].filter((f) => !have.has(f));
  const extra = [...have].filter((f) => !want.has(f));
  if (missing.length || extra.length) {
    return { kind: "needs-review", reason: `The review does not match the current flags (missing: ${missing.join(", ") || "none"}; unknown: ${extra.join(", ") || "none"}).` };
  }
  const refused = r.data.decisions.filter((d) => !d.accepted);
  if (refused.length > 0) return { kind: "rejected", reason: `The reviewer rejected: ${refused.map((d) => `${d.flag} (${d.reason})`).join("; ")}` };
  return { kind: "accepted", decisions: r.data.decisions };
}
