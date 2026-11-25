import type { SpecScenario } from "./design.js";
import type { Story } from "./schemas.js";
import type { ProductSpec } from "./spec.js";

export interface TraceTest {
  title: string;
  passed: boolean;
}

export interface TraceRow {
  requirementId: string;
  text: string;
  priority: string;
  /** covered: built, specified and proven by a passing test. descoped: removed by the user. */
  status: "covered" | "descoped" | "missing";
  stories: { id: string; title: string; status: string }[];
  scenarios: { name: string; file: string; tests: TraceTest[] }[];
  note?: string;
}

/**
 * The traceability matrix: requirement -> story -> scenario -> test -> result. Built by the CLI from
 * the plan state and the measured test report, never from anyone's claim.
 */
export function buildTraceability(input: {
  spec: ProductSpec;
  stories: Record<string, Story>;
  scenarios: SpecScenario[];
  /** Every test the final run executed (title, passed). Undefined before final testing. */
  tests: TraceTest[] | undefined;
}): TraceRow[] {
  const all = Object.values(input.stories);
  return input.spec.requirements.map((req) => {
    const stories = all.filter((s) => s.requirements.includes(req.id));
    const live = stories.filter((s) => s.status !== "removed" && s.status !== "split");
    const row: TraceRow = {
      requirementId: req.id,
      text: req.text,
      priority: req.priority,
      status: "missing",
      stories: stories.map((s) => ({ id: s.id, title: s.title, status: s.status })),
      scenarios: input.scenarios
        .filter((sc) => sc.requirementId === req.id)
        .map((sc) => ({
          name: sc.name,
          file: sc.file,
          tests: (input.tests ?? []).filter((t) => t.title.toLowerCase().includes(sc.name.toLowerCase())),
        })),
    };
    if (live.length > 0 && live.every((s) => s.status === "descoped")) {
      return { ...row, status: "descoped", note: "descoped by user" };
    }
    const problems: string[] = [];
    if (!live.some((s) => s.status === "merged")) problems.push("no merged story delivers it");
    if (row.scenarios.length === 0) problems.push("no spec scenario");
    for (const sc of row.scenarios) {
      if (sc.tests.length === 0) problems.push(`scenario "${sc.name}" has no test`);
      else if (sc.tests.some((t) => !t.passed)) problems.push(`scenario "${sc.name}" has a failing test`);
    }
    return problems.length ? { ...row, note: problems.join("; ") } : { ...row, status: "covered" };
  });
}

/** Requirements the user descoped: every story that delivers them is descoped (or removed). */
export function descopedRequirementIds(spec: ProductSpec, stories: Record<string, Story>): Set<string> {
  const all = Object.values(stories);
  const out = new Set<string>();
  for (const req of spec.requirements) {
    const live = all.filter((s) => s.requirements.includes(req.id) && s.status !== "removed" && s.status !== "split");
    if (live.length > 0 && live.every((s) => s.status === "descoped")) out.add(req.id);
  }
  return out;
}

export function renderTraceabilityMd(rows: TraceRow[]): string {
  const lines = [
    "# Traceability matrix",
    "",
    "| Requirement | Status | Stories | Scenarios and tests |",
    "|---|---|---|---|",
  ];
  for (const r of rows) {
    const stories = r.stories.map((s) => `${s.id} (${s.status})`).join(", ") || "none";
    const scen =
      r.scenarios
        .map((s) => `${s.name}: ${s.tests.length ? s.tests.map((t) => `${t.passed ? "PASS" : "FAIL"} ${t.title}`).join("; ") : "NO TEST"}`)
        .join("<br>") || "none";
    lines.push(`| ${r.requirementId}: ${r.text} | ${r.status === "descoped" ? "descoped by user" : r.status}${r.status === "missing" && r.note ? ` (${r.note})` : ""} | ${stories} | ${scen} |`);
  }
  return lines.join("\n") + "\n";
}
