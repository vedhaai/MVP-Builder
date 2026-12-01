import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const validSpec = {
  name: "Team Task Tracker",
  summary: "Small teams track tasks on a shared board.",
  roles: [
    { name: "admin", description: "Manages the team" },
    { name: "member", description: "Works on tasks" },
  ],
  entities: [{ name: "Task", description: "A unit of work", fields: [{ name: "title", type: "string" }] }],
  pages: [{ name: "Board", route: "/board", description: "Task board", roles: ["admin", "member"] }],
  journeys: [{ name: "Create a task", steps: ["Open board", "Click new", "Save"] }],
  requirements: [
    { id: "R1", text: "Members can create tasks", priority: "must" },
    { id: "R2", text: "Admins can invite members", priority: "should" },
  ],
};

export const validPlan = {
  features: [
    { id: "F1", title: "Tasks", description: "Task CRUD", requirementIds: ["R1"] },
    { id: "F2", title: "Invites", description: "Invite members", requirementIds: ["R2"] },
  ],
  epics: [
    { id: "E1", title: "Core", featureIds: ["F1"] },
    { id: "E2", title: "Teams", featureIds: ["F2"] },
  ],
  phases: [{ name: "MVP", epicIds: ["E1", "E2"] }],
};

export function put(root: string, rel: string, content: string | object): void {
  const target = join(root, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  // every final review comes with a passing production-readiness report, unless the test wrote its own
  if (rel.endsWith("reviews/review-final.json")) {
    const ready = join(root, rel.replace("reviews/review-final.json", "reports/readiness.json"));
    if (!existsSync(ready)) {
      mkdirSync(dirname(ready), { recursive: true });
      const areas = ["security", "scalability", "reliability", "cost", "performance", "accessibility", "testing", "infrastructure"].map((area) => ({
        area, status: "pass", summary: `Checked ${area} against the repo and the CI results.`, findings: [],
      }));
      writeFileSync(ready, JSON.stringify({ areas }, null, 2));
    }
    // ...and the files the pre-handover check looks for, in the primary repo (or the spec, web and api repos)
    const first = rel.split("/")[0]!;
    const separate = first.endsWith("-spec");
    const stem = first.replace(/-spec$/, "");
    const code = separate ? [`${stem}-web`, `${stem}-api`] : [first];
    const server = separate ? `${stem}-api` : first;
    const docs: [string, string][] = [
      ...code.map((d): [string, string] => [`${d}/.github/workflows/ci.yml`, "name: ci\n"]),
      [`${server}/Dockerfile`, "FROM scratch\n"],
      [`${server}/docker-compose.yml`, "services: {}\n"],
      [`${server}/infra/main.bicep`, "// infra\n"],
      [`${first}/docs/runbook.md`, "# Runbook\n"],
      [`${first}/docs/production-readiness.md`, "# Production readiness\n"],
    ];
    for (const [f, text] of docs) {
      const abs = join(root, f);
      if (existsSync(abs)) continue;
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, text);
      // keep the stand-in files out of the "uncommitted changes" check; a real build commits them in a story
      const repoDir = join(root, f.split("/")[0]!);
      const exclude = join(repoDir, ".git", "info", "exclude");
      if (existsSync(join(repoDir, ".git"))) {
        mkdirSync(dirname(exclude), { recursive: true });
        appendFileSync(exclude, `/${f.split("/").slice(1).join("/")}
`);
      }
    }
  }
}

export const DRAFT = ".mvpb/draft";
