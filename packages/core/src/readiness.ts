/**
 * Production-readiness gate. Before handover the reviewer judges the finished app in eight areas and
 * writes reports/readiness.json. The CLI refuses to accept it while any area has an open critical
 * finding, so the app goes back to the coder until the critical items are fixed.
 */
export const READINESS_AREAS = [
  "security",
  "scalability",
  "reliability",
  "cost",
  "performance",
  "accessibility",
  "testing",
  "infrastructure",
] as const;
export type ReadinessArea = (typeof READINESS_AREAS)[number];

export interface ReadinessFinding {
  severity: "critical" | "major" | "minor";
  message: string;
  /** What to change. Required for critical and major findings. */
  fix?: string;
  /** true once the coder fixed it and the reviewer re-checked it */
  resolved?: boolean;
}

export interface ReadinessArea_ {
  area: ReadinessArea;
  status: "pass" | "fail" | "not_applicable";
  /** Why, in one or two sentences, citing files or measured results. Required for not_applicable. */
  summary: string;
  findings: ReadinessFinding[];
}

export interface ReadinessReport {
  areas: ReadinessArea_[];
}

export function parseReadiness(text: string): { report?: ReadinessReport; errors: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { errors: ["readiness.json is not valid JSON"] };
  }
  const areas = (raw as { areas?: unknown }).areas;
  if (!Array.isArray(areas)) return { errors: ['readiness.json needs an "areas" array'] };
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const a of areas as Partial<ReadinessArea_>[]) {
    const name = String(a.area);
    if (!(READINESS_AREAS as readonly string[]).includes(name)) {
      errors.push(`unknown area "${name}" (use ${READINESS_AREAS.join(", ")})`);
      continue;
    }
    seen.add(name);
    if (!a.status || !["pass", "fail", "not_applicable"].includes(a.status)) errors.push(`${name}: status must be pass, fail or not_applicable`);
    if (!a.summary || a.summary.trim().length < 20) errors.push(`${name}: write a summary that cites files or measured results`);
    const findings = Array.isArray(a.findings) ? a.findings : [];
    const open = findings.filter((f) => f.severity === "critical" && !f.resolved);
    for (const f of findings) {
      if ((f.severity === "critical" || f.severity === "major") && !f.fix) errors.push(`${name}: every critical or major finding needs a "fix"`);
    }
    if (a.status === "pass" && open.length > 0) errors.push(`${name}: cannot pass with open critical findings (${open.map((f) => f.message).join("; ")})`);
    if (a.status === "fail" && open.length === 0) errors.push(`${name}: a fail needs at least one open critical finding that says what to fix`);
  }
  for (const area of READINESS_AREAS) if (!seen.has(area)) errors.push(`missing area "${area}"`);
  const failed = (areas as Partial<ReadinessArea_>[]).filter((a) => a.status === "fail").map((a) => a.area);
  if (errors.length === 0 && failed.length > 0) {
    errors.push(
      `not production ready: ${failed.join(", ")} still ha${failed.length === 1 ? "s" : "ve"} critical findings. Send them back to the coder, fix them, and review again until every area passes. The app is not handed over until then`,
    );
  }
  return errors.length > 0 ? { errors } : { report: { areas: areas as ReadinessArea_[] }, errors };
}
