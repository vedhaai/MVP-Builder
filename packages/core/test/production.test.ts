import { describe, expect, test } from "vitest";
import { detectProduction, fullProfile, missingProductionFiles, nextSetup, profileRules, type SetupAnswers } from "../src/index.js";

const base: SetupAnswers = {
  platform: "github", name: "x", owner: "alice", repoMode: "create-new", layout: "monorepo",
  frontend: "react", backend: "node-express", database: "postgres", orm: "none", ui: "none", styling: "none", state: "none", auth: "none",
};
const facts = (over = {}) => ({ productName: "X", signedIn: true, owners: [{ login: "alice", type: "user" as const, canCreateRepo: true, canCreateBoard: true }], ...over });

describe("production profile questions", () => {
  test("scale, tenancy, compliance and cloud are asked after the extras", () => {
    expect(nextSetup(base, facts())).toMatchObject({ kind: "question", question: { key: "scale", default: "small" } });
    expect(nextSetup({ ...base, scale: "growth" }, facts())).toMatchObject({ question: { key: "tenancy" } });
  });

  test("what the requirement names is used without asking", () => {
    const d = detectProduction("A multi-tenant SaaS on AWS, GDPR and SOC 2 compliant, for millions of users");
    expect(d).toEqual({ tenancy: "multi", compliance: "gdpr,soc2", cloud: "aws", scale: "large" });
    expect(nextSetup(base, facts({ detectedProd: d }))).toMatchObject({ question: { key: "board" } });
  });
});

describe("the profile decides what is mandatory", () => {
  test("small scale adds no queue or multi-region; large adds both", () => {
    const small = profileRules(fullProfile({})).join(" ");
    expect(small).not.toContain("job queue");
    const large = profileRules(fullProfile({ scale: "large" })).join(" ");
    expect(large).toContain("job queue");
    expect(large).toContain("multi-region");
  });

  test("multi-tenant and compliance add their rules", () => {
    const r = profileRules(fullProfile({ tenancy: "multi", compliance: "hipaa,pci", cloud: "aws" })).join("\n");
    expect(r).toContain("one tenant can never read or write another's data");
    expect(r).toContain("HIPAA");
    expect(r).toContain("PCI DSS");
    expect(r).toContain("Terraform");
  });
});

describe("pre-handover file check", () => {
  const io = (files: string[]) => ({
    read: (p: string) => (files.includes(p) ? "x" : undefined),
    list: (d: string) => files.filter((f) => f.startsWith(`${d}/`)).map((f) => f.slice(d.length + 1)),
  });
  const ok = [
    "app/.github/workflows/ci.yml", "app/Dockerfile", "app/docker-compose.yml", "app/infra/main.bicep",
    "app/docs/runbook.md", "app/docs/production-readiness.md",
  ];
  const repos = { main: { dir: "app" } };

  test("passes when everything is there", () => {
    expect(missingProductionFiles(io(ok), repos, fullProfile({}))).toEqual([]);
  });

  test("names each missing file", () => {
    const e = missingProductionFiles(io(["app/README.md"]), repos, fullProfile({}));
    expect(e.join("\n")).toContain("app/Dockerfile");
    expect(e.join("\n")).toContain(".github/workflows");
    expect(e.join("\n")).toContain("app/infra/");
    expect(e.join("\n")).toContain("docs/runbook.md");
  });

  test("the profile adds required docs", () => {
    const e = missingProductionFiles(io(ok), repos, fullProfile({ compliance: "gdpr", scale: "large" }));
    expect(e.join("\n")).toContain("docs/compliance.md");
    expect(e.join("\n")).toContain("docs/multi-region.md");
  });

  test("a static site needs no Dockerfile", () => {
    const files = ok.filter((f) => !f.endsWith("Dockerfile") && !f.includes("compose"));
    expect(missingProductionFiles(io(files), repos, fullProfile({}), { staticSite: true })).toEqual([]);
  });
});
