import type { ReportSpec } from "./config.js";

export interface Counts {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
}

export const emptyCounts = (): Counts => ({ total: 0, passed: 0, failed: 0, skipped: 0 });

export const addCounts = (a: Counts, b: Counts): Counts => ({
  total: a.total + b.total,
  passed: a.passed + b.passed,
  failed: a.failed + b.failed,
  skipped: a.skipped + b.skipped,
});

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Vitest `--reporter=json`. Counts come from the report, never from what the agent says. */
export function parseVitestJson(text: string): Counts {
  const j = JSON.parse(text) as Record<string, unknown>;
  const skipped = num(j["numPendingTests"]) + num(j["numTodoTests"]);
  return { total: num(j["numTotalTests"]), passed: num(j["numPassedTests"]), failed: num(j["numFailedTests"]), skipped };
}

/** Playwright `json` reporter: stats.expected = passed, unexpected = failed, flaky counts as passed with a retry. */
export function parsePlaywrightJson(text: string): Counts {
  const stats = (JSON.parse(text) as { stats?: Record<string, unknown> }).stats ?? {};
  const passed = num(stats["expected"]) + num(stats["flaky"]);
  const failed = num(stats["unexpected"]);
  const skipped = num(stats["skipped"]);
  return { total: passed + failed + skipped, passed, failed, skipped };
}

export function parseReport(spec: ReportSpec, text: string): Counts {
  return spec.format === "vitest-json" ? parseVitestJson(text) : parsePlaywrightJson(text);
}

export interface TestResult {
  title: string;
  /** passed (expected), failed, or skipped. A flaky test passed on retry and counts as passed. */
  status: "passed" | "failed" | "skipped";
}

interface PwSuite {
  title?: string;
  specs?: { title: string; tests?: { status?: string; results?: { status?: string }[] }[] }[];
  suites?: PwSuite[];
}

/** Every test in a Playwright JSON report, with the full title (describe blocks included). */
export function playwrightTests(text: string): TestResult[] {
  const out: TestResult[] = [];
  const walk = (s: PwSuite, trail: string[]) => {
    const here = s.title && !/\.(spec|test)\.[cm]?[jt]sx?$/.test(s.title) ? [...trail, s.title] : trail;
    for (const spec of s.specs ?? []) {
      const tests = spec.tests ?? [];
      const statuses = tests.map((t) => t.status ?? "");
      const status: TestResult["status"] = statuses.some((x) => x === "unexpected")
        ? "failed"
        : statuses.length > 0 && statuses.every((x) => x === "skipped")
          ? "skipped"
          : "passed";
      out.push({ title: [...here, spec.title].join(" > "), status });
    }
    for (const child of s.suites ?? []) walk(child, here);
  };
  const root = JSON.parse(text) as PwSuite;
  for (const s of root.suites ?? []) walk(s, []);
  return out;
}
