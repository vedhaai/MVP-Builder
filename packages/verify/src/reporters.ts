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
