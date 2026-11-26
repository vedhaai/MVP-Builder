import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  baseDir,
  buildTraceability,
  checkDesign,
  descopedRequirementIds,
  parseSpec,
  renderTraceabilityMd,
  type DesignIO,
  type Engine,
  type PlannedStory,
  type ProductSpec,
  type TraceRow,
} from "@mvpb/core";
import {
  parseMvpbConfig,
  playwrightTests,
  runChecks,
  scanSecrets,
  shellRunner,
  scrubEnv,
  type CommandRunner,
  type MvpbConfig,
  type SecretFinding,
  type TestResult,
} from "@mvpb/verify";
import { listFilesUnder } from "./files.js";
import { makeHasher } from "./hash.js";
import type { GitRunner } from "./push.js";

export interface FinalTestDeps {
  root: string;
  engine: Engine;
  git: GitRunner;
  run?: CommandRunner;
}

export function designIo(root: string): DesignIO {
  return {
    read: (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), "utf8") : undefined),
    list: (dir) => listFilesUnder(join(root, dir)),
  };
}

function specOf(d: FinalTestDeps): { spec: ProductSpec; base: string } {
  const base = baseDir(d.engine.state);
  const spec = parseSpec(readFileSync(join(d.root, base, "product-spec.json"), "utf8")).spec;
  if (!spec) throw new Error("The product spec is invalid.");
  return { spec, base };
}

const codeRoles = (layout: string) => (layout === "separate" ? ["web", "api"] : ["main"]);
const testRepoRole = (layout: string) => (layout === "separate" ? "web" : "main");

/** The story in which the tester writes the end-to-end tests. Every item is a checklist task on the board. */
export function finalTestStory(d: FinalTestDeps): PlannedStory {
  const { spec, base } = specOf(d);
  const state = d.engine.state;
  const layout = String(state.setup["layout"] ?? "monorepo");
  const descoped = descopedRequirementIds(spec, state.stories);
  const scenarios = checkDesign(spec, designIo(d.root), base).scenarios.filter((s) => !descoped.has(s.requirementId));
  const lastWave = Math.max(0, ...Object.values(state.stories).map((s) => s.wave));
  return {
    key: "final-tests",
    title: "Final end-to-end tests",
    acceptance: [
      ...scenarios.map((s) => `Scenario "${s.name}" (${s.requirementId}): a Playwright test whose title contains the scenario name`),
      ...spec.roles.map((r) => `Role "${r.name}": a permission test whose title contains "${r.name}" and "permission" (what this role may and may not do)`),
      ...spec.pages.map((p) => `Page "${p.name}": an axe accessibility test whose title contains "${p.name}" and "accessibility"`),
      "The tests exercise the real built app, not mocks of the code under test",
    ],
    dependsOn: [],
    repos: [testRepoRole(layout)],
    points: 5,
    wave: lastWave + 1,
    requirements: [],
  };
}

interface RepoResult {
  role: string;
  dir: string;
  steps: { name: string; ok: boolean; detail?: string }[];
  tests: TestResult[];
}

export interface FinalReport {
  schema: 1;
  runAt: string;
  environment: { fresh: boolean };
  repos: RepoResult[];
  tests: { total: number; passed: number; failed: number; skipped: number };
  scenarios: { requirementId: string; name: string; tests: string[] }[];
  missingScenarios: { requirementId: string; name: string }[];
  roles: { role: string; tests: string[] }[];
  missingRoles: string[];
  pages: { page: string; tests: string[] }[];
  missingPages: string[];
  audit: { repo: string; ok: boolean; detail: string }[];
  secrets: { ok: boolean; findings: SecretFinding[] };
  failures: string[];
  ok: boolean;
}

async function trackedFiles(d: FinalTestDeps, abs: string, dir: string): Promise<{ path: string; text: string }[]> {
  const r = await d.git(["ls-files", "-z"], { cwd: abs });
  if (r.code !== 0) return [];
  const out: { path: string; text: string }[] = [];
  for (const rel of r.stdout.split("\0").filter(Boolean)) {
    const p = join(abs, rel);
    try {
      if (statSync(p).size > 1_000_000) continue;
      const text = readFileSync(p, "utf8");
      if (text.includes("\0")) continue;
      out.push({ path: `${dir}/${rel}`, text });
    } catch {
      // unreadable or removed: not a secret
    }
  }
  return out;
}

/**
 * The final test run, owned by the CLI. Fresh environment (services reset), the declared e2e step,
 * the dependency audit, the secret scan, and coverage rules read from the test report itself: one
 * passing test per spec scenario, per user role, and an accessibility test per page.
 */
export async function runFinalTesting(d: FinalTestDeps): Promise<{ report: FinalReport; rows: TraceRow[] }> {
  const { spec, base } = specOf(d);
  const state = d.engine.state;
  const layout = String(state.setup["layout"] ?? "monorepo");
  const repos = (state.setup["repos"] ?? {}) as Record<string, { dir: string }>;
  const run = d.run ?? shellRunner;
  const results: RepoResult[] = [];
  const audit: FinalReport["audit"] = [];
  const secretFiles: { path: string; text: string }[] = [];
  const failures: string[] = [];

  for (const role of codeRoles(layout)) {
    const r = repos[role];
    if (!r) continue;
    const abs = join(d.root, r.dir);
    const file = join(abs, "mvpb.json");
    if (!existsSync(file)) {
      failures.push(`${r.dir} has no mvpb.json`);
      continue;
    }
    const cfg = parseMvpbConfig(readFileSync(file, "utf8")).config as MvpbConfig | undefined;
    if (!cfg) {
      failures.push(`${r.dir}/mvpb.json is invalid`);
      continue;
    }
    const result: RepoResult = { role, dir: r.dir, steps: [], tests: [] };
    if (cfg.e2e) {
      const report = await runChecks(cfg, { cwd: abs, withServices: true, fresh: true, only: ["install", "migrate", "e2e"], run });
      result.steps = report.steps.map((s) => ({ name: s.name, ok: s.ok, ...(s.detail ? { detail: s.detail } : {}) }));
      for (const spec2 of cfg.e2e.reports) {
        const p = join(abs, spec2.path);
        if (existsSync(p)) result.tests.push(...playwrightTests(readFileSync(p, "utf8")));
      }
      for (const s of report.steps.filter((x) => !x.ok)) failures.push(`${r.dir}: ${s.name} failed${s.detail ? ` (${s.detail})` : ""}`);
    }
    if (cfg.audit) {
      const res = await run(cfg.audit, { cwd: abs, env: scrubEnv(process.env, cfg.env), timeoutMs: 5 * 60_000 });
      audit.push({ repo: r.dir, ok: res.code === 0, detail: res.code === 0 ? "no high-severity vulnerabilities" : res.output.slice(-1500) });
      if (res.code !== 0) failures.push(`${r.dir}: dependency audit found high-severity vulnerabilities`);
    }
    secretFiles.push(...(await trackedFiles(d, abs, r.dir)));
    results.push(result);
  }

  const allTests = results.flatMap((r) => r.tests);
  const passing = allTests.filter((t) => t.status === "passed");
  const match = (needle: string, extra?: string) =>
    passing.filter((t) => t.title.toLowerCase().includes(needle.toLowerCase()) && (!extra || t.title.toLowerCase().includes(extra.toLowerCase()))).map((t) => t.title);

  const descopedIds = descopedRequirementIds(spec, state.stories);
  const allScenarios = checkDesign(spec, designIo(d.root), base).scenarios;
  const scenarios = allScenarios.filter((s) => !descopedIds.has(s.requirementId));
  const scenarioRows = scenarios.map((s) => ({ requirementId: s.requirementId, name: s.name, tests: match(s.name) }));
  const missingScenarios = scenarioRows.filter((s) => s.tests.length === 0).map(({ requirementId, name }) => ({ requirementId, name }));
  const roleRows = spec.roles.map((r) => ({ role: r.name, tests: match(r.name, "permission") }));
  const pageRows = spec.pages.map((p) => ({ page: p.name, tests: match(p.name, "accessib") }));
  const missingRoles = roleRows.filter((r) => r.tests.length === 0).map((r) => r.role);
  const missingPages = pageRows.filter((p) => p.tests.length === 0).map((p) => p.page);

  const secrets = scanSecrets(secretFiles);
  for (const t of allTests.filter((x) => x.status === "failed")) failures.push(`failing test: ${t.title}`);
  if (allTests.length === 0) failures.push("the end-to-end run reported no tests");
  for (const s of missingScenarios) failures.push(`no passing test for scenario "${s.name}" (${s.requirementId})`);
  for (const r of missingRoles) failures.push(`no passing permission test for the role "${r}"`);
  for (const p of missingPages) failures.push(`no passing accessibility test for the page "${p}"`);
  for (const s of secrets) failures.push(`possible secret (${s.kind}) in ${s.path}:${s.line}`);

  const rows = buildTraceability({
    spec,
    stories: state.stories,
    scenarios: allScenarios,
    tests: allTests.map((t) => ({ title: t.title, passed: t.status === "passed" })),
  });
  const report: FinalReport = {
    schema: 1,
    runAt: new Date().toISOString(),
    environment: { fresh: true },
    repos: results,
    tests: {
      total: allTests.length,
      passed: passing.length,
      failed: allTests.filter((t) => t.status === "failed").length,
      skipped: allTests.filter((t) => t.status === "skipped").length,
    },
    scenarios: scenarioRows,
    missingScenarios,
    roles: roleRows,
    missingRoles,
    pages: pageRows,
    missingPages,
    audit,
    secrets: { ok: secrets.length === 0, findings: secrets },
    failures,
    ok: failures.length === 0,
  };
  return { report, rows };
}

/** Write test-report.json and the matrix, and record the run so the report cannot be hand-edited. */
export function writeFinalReport(d: FinalTestDeps, report: FinalReport, rows: TraceRow[]): string {
  const base = baseDir(d.engine.state);
  const dir = join(d.root, base, "reports");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "test-report.json");
  writeFileSync(path, JSON.stringify(report, null, 2));
  writeFileSync(join(dir, "traceability.json"), JSON.stringify(rows, null, 2));
  writeFileSync(join(dir, "traceability.md"), renderTraceabilityMd(rows));
  mkdirSync(dirname(path), { recursive: true });
  d.engine.recordFinalTesting({ hash: makeHasher(d.root)([`${base}/reports/test-report.json`], base), ok: report.ok });
  return path;
}

/** What failed, as bug stories the build loop can pick up. Grouped so a bad run does not flood the board. */
export function bugStories(d: FinalTestDeps, report: FinalReport): PlannedStory[] {
  const state = d.engine.state;
  const layout = String(state.setup["layout"] ?? "monorepo");
  const wave = state.finalTests ? (state.stories[state.finalTests.storyId]?.wave ?? 0) : 0;
  const repo = [testRepoRole(layout)];
  const story = (key: string, title: string, acceptance: string[], repos = repo): PlannedStory => ({
    key, title, acceptance, dependsOn: [], repos, points: 2, wave, requirements: [],
  });
  const out: PlannedStory[] = [];
  const failing = report.repos.flatMap((r) => r.tests.filter((t) => t.status === "failed").map((t) => ({ title: t.title, role: r.role })));
  for (const f of failing.slice(0, 8)) out.push(story(`bug-${out.length + 1}`, `Bug: ${f.title.slice(0, 70)}`, [`The test "${f.title}" passes on a fresh environment`], [f.role]));
  if (failing.length > 8) out.push(story("bug-more", `Bug: ${failing.length - 8} more failing tests`, failing.slice(8).map((f) => `The test "${f.title}" passes`)));
  const missing = [
    ...report.missingScenarios.map((s) => `Add a passing test for scenario "${s.name}" (${s.requirementId})`),
    ...report.missingRoles.map((r) => `Add a passing permission test for the role "${r}"`),
    ...report.missingPages.map((p) => `Add a passing accessibility test for the page "${p}"`),
  ];
  if (missing.length > 0) out.push(story("missing-tests", "Add the missing end-to-end tests", missing));
  const failedSteps = report.repos.flatMap((r) => r.steps.filter((s) => !s.ok && !/^(e2e)$/.test(s.name)).map((s) => `${r.dir}: ${s.name} passes on a fresh environment`));
  if (failedSteps.length > 0) out.push(story("env", "Bug: the build does not work on a fresh environment", failedSteps));
  const bad = report.audit.filter((a) => !a.ok);
  if (bad.length > 0) out.push(story("audit", "Bug: fix high-severity dependency vulnerabilities", bad.map((a) => `${a.repo}: the dependency audit reports no high-severity vulnerabilities`), codeRoles(layout)));
  if (!report.secrets.ok) {
    out.push(story("secrets", "Bug: remove committed secrets", [...new Set(report.secrets.findings.map((s) => `${s.path}: remove the ${s.kind} and rotate it`))], codeRoles(layout)));
  }
  if (out.length === 0) out.push(story("final-fix", "Bug: final testing failed", report.failures.slice(0, 10)));
  return out;
}
