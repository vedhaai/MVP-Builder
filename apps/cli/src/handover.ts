import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { baseDir, parseSpec, renderTraceabilityMd, type Engine, type ProductSpec, type TraceRow } from "@mvpb/core";
import { finishMessage, localRunGuide, type Layout } from "@mvpb/templates";
import type { FinalReport } from "./finaltest.js";
import type { PreviewRecord } from "./preview.js";

export interface HandoverFiles {
  report: string;
  runGuide: string;
}

type Repos = Record<string, { owner: string; name: string; url: string; dir: string }>;

const readJson = <T>(p: string): T | undefined => {
  try {
    return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The acceptance report, assembled from what the CLI measured and recorded: the plan state, the
 * final test report, the traceability matrix, reviewer decisions and the user's own decisions.
 * Nothing in it comes from an agent's summary.
 */
export function buildHandover(root: string, engine: Engine): HandoverFiles {
  const state = engine.state;
  const base = baseDir(state);
  const layout = String(state.setup["layout"]) as Layout;
  const repos = (state.setup["repos"] ?? {}) as Repos;
  const spec: ProductSpec | undefined = parseSpec(readFileSync(join(root, base, "product-spec.json"), "utf8")).spec;
  const title = spec?.name ?? String(state.setup["name"]);
  const test = readJson<FinalReport>(join(root, base, "reports", "test-report.json"));
  const rows = readJson<TraceRow[]>(join(root, base, "reports", "traceability.json")) ?? [];
  const stories = Object.values(state.stories).sort((a, b) => a.id.localeCompare(b.id));
  const board = state.setup["boardInfo"] as { url: string } | undefined;
  const preview = state.setup["preview"] as PreviewRecord | undefined;
  const protection = (state.setup["protection"] ?? {}) as Record<string, { protected: boolean; reason?: string }>;

  const dirs = Object.fromEntries(Object.entries(repos).map(([role, r]) => [role, r.dir]));
  const runGuide = localRunGuide({ stack: String(state.setup["stack"] ?? "react-node-postgres"), layout, title, dirs });

  const merged = stories.filter((s) => s.status === "merged");
  const descoped = stories.filter((s) => s.status === "descoped");
  const points = (list: typeof stories) => list.reduce((n, s) => n + s.points, 0);
  const prLinks = (s: (typeof stories)[number]) =>
    Object.entries(s.repoState)
      .filter(([, r]) => r.prUrl)
      .map(([role, r]) => `[${role} PR](${r.prUrl})`)
      .join(", ");

  const decisions: string[] = [];
  for (const s of stories) {
    for (const d of s.integrity?.decisions ?? []) {
      decisions.push(`- ${s.id}: the reviewer ${d.accepted ? "accepted" : "rejected"} the test-integrity flag \`${d.flag}\`: ${d.reason}`);
    }
  }
  for (const d of state.reviewDecisions) {
    decisions.push(`- You ${d.action === "override" ? "accepted a failed" : "asked for another attempt at the"} ${d.checkpoint} review (${d.at.slice(0, 10)}): ${d.note}`);
  }
  for (const s of descoped) decisions.push(`- ${s.id} "${s.title}" was descoped by the user.`);
  for (const [role, p] of Object.entries(protection)) {
    if (!p.protected) decisions.push(`- WARNING: main in the ${role} repo is NOT protected (${p.reason ?? "unknown reason"}). Agents work through PRs by convention only there.`);
  }

  const lines: string[] = [
    `# ${title}: handover`,
    "",
    `Built by MVP Builder. ${merged.length} stories merged (${points(merged)} points)${descoped.length ? `, ${descoped.length} descoped by the user` : ""}.`,
    "",
    "## Where everything is",
    "",
    ...Object.entries(repos).map(([role, r]) => `- ${role === "main" ? "Repository" : `${role} repository`}: ${r.url} (folder \`${r.dir}\`)`),
    ...(board ? [`- Board: ${board.url}`] : []),
    `- Plan, specs, stories, reviews and reports: \`${base}/\``,
    ...(preview?.lastDeploy?.url ? [`- Live preview: ${preview.lastDeploy.url}`] : []),
    "",
    "## Run it on your machine",
    "",
    `The full guide is in \`${base}/reports/run-guide.md\`. In short:`,
    "",
    ...runGuide.split("\n").filter((l) => l.startsWith("cd ") || l.startsWith("docker ") || l.startsWith("pnpm ") || l.startsWith("DATABASE_URL")).map((l) => `    ${l}`),
    "",
    "## What was measured",
    "",
  ];
  if (test) {
    lines.push(
      `Final testing ran on a fresh environment on ${test.runAt.slice(0, 10)}: ${test.tests.passed} of ${test.tests.total} end-to-end tests passed.`,
      "",
      `- Spec scenarios with a passing test: ${test.scenarios.length - test.missingScenarios.length} of ${test.scenarios.length}`,
      `- User roles with a permission test: ${test.roles.length - test.missingRoles.length} of ${test.roles.length}`,
      `- Pages with an accessibility (axe) test: ${test.pages.length - test.missingPages.length} of ${test.pages.length}`,
      `- Dependency audit: ${test.audit.every((a) => a.ok) ? "no high-severity vulnerabilities" : "FINDINGS, see the test report"}`,
      `- Secret scan: ${test.secrets.ok ? "nothing found" : `${test.secrets.findings.length} possible secrets`}`,
      "",
    );
  } else {
    lines.push("No final test report was found.", "");
  }
  lines.push("## Requirements, stories and tests", "", ...renderTraceabilityMd(rows).split("\n").slice(2), "");
  lines.push("## Stories", "", "| Story | Wave | Points | Status | Pull requests |", "|---|---|---|---|---|");
  for (const s of stories) lines.push(`| ${s.id}: ${s.title} | ${s.wave} | ${s.points} | ${s.status === "descoped" ? "descoped by user" : s.status} | ${prLinks(s) || "none"} |`);
  lines.push("", "## Decisions and exceptions", "", ...(decisions.length ? decisions : ["None: nothing was overridden, descoped or left unprotected."]), "");
  lines.push("## Preview deploy", "");
  if (!preview) lines.push("Not set up. It is optional: `mvpb preview setup` creates an Azure preview (about $18 to $30 per month while it exists).");
  else if (preview.lastDeploy?.status === "succeeded") lines.push(`Live at ${preview.lastDeploy.url ?? "(see the Azure portal)"}. Remove it with \`mvpb preview destroy\`.`);
  else if (preview.lastDeploy?.status === "failed") lines.push(`The last deploy FAILED (${preview.lastDeploy.runUrl}); a previous deployment, if any, is untouched. Azure resources exist in ${preview.resourceGroup}; remove them with \`mvpb preview destroy\`.`);
  else lines.push(`Set up but not deployed yet (resource group ${preview.resourceGroup}). Run \`mvpb preview deploy\`, or remove it with \`mvpb preview destroy\`.`);
  lines.push("");
  return { report: lines.join("\n"), runGuide };
}

export function writeHandover(root: string, engine: Engine): string {
  const files = buildHandover(root, engine);
  const dir = join(root, baseDir(engine.state), "reports");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "handover.md"), files.report);
  writeFileSync(join(dir, "run-guide.md"), files.runGuide);
  return join(dir, "handover.md");
}

/** The closing message once everything is merged: the project is done, how to start it, and a thank-you. */
export function completionMessage(engine: Engine): string {
  const state = engine.state;
  const repos = (state.setup["repos"] ?? {}) as Repos;
  const spec = (() => {
    try {
      return parseSpec(readFileSync(join(engine.root, baseDir(state), "product-spec.json"), "utf8")).spec;
    } catch {
      return undefined;
    }
  })();
  return finishMessage({
    stack: String(state.setup["stack"] ?? "react-node-postgres"),
    layout: String(state.setup["layout"] ?? "monorepo") as Layout,
    title: spec?.name ?? String(state.setup["name"] ?? "Your product"),
    dirs: Object.fromEntries(Object.entries(repos).map(([role, r]) => [role, r.dir])),
    repos: Object.values(repos).map((r) => r.url),
    report: `${baseDir(state)}/reports/handover.md`,
  });
}
