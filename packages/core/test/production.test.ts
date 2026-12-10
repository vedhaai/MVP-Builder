import { describe, expect, test } from "vitest";
import { detectProduction, fullProfile, missingProductionFiles, nextSetup, ownerTasks, profileRules, type SetupAnswers } from "../src/index.js";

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

describe("plain words are enough to switch the right rules on", () => {
  test("payments, EU and India users, patients, children", () => {
    expect(detectProduction("A shop where people pay by credit card").compliance).toBe("pci");
    expect(detectProduction("We will take payments with Stripe").compliance).toBe("pci");
    expect(detectProduction("Customers in the EU can book online").compliance).toBe("gdpr");
    expect(detectProduction("Our users in India sign up with a phone number").compliance).toBe("dpdp");
    expect(detectProduction("A patient portal for a clinic").compliance).toBe("hipaa");
    expect(detectProduction("An app for children's accounts").compliance).toBe("coppa");
    expect(detectProduction("California residents can opt out").compliance).toBe("ccpa");
  });
  test("several at once, in a stable order", () => {
    expect(detectProduction("Card payments from EU customers and users in India").compliance).toBe("gdpr,pci,dpdp");
  });
  test("the interviewer's risk answers are read, and 'no' or silence adds nothing", () => {
    const md = "Sell cakes\n\n## Risk answers\n- Card payments: yes\n- Users in the EU: yes\n- Children's data: yes\n";
    expect(detectProduction(md).compliance).toBe("gdpr,pci,coppa");
    expect(detectProduction("Sell cakes\n\n## Risk answers\n").compliance).toBeUndefined();
  });
  test("words that only look alike do not count", () => {
    expect(detectProduction("A bakery site with kids' birthday cakes and a menu").compliance).toBeUndefined();
    expect(detectProduction("Order by phone, pay at the counter").compliance).toBeUndefined();
    expect(detectProduction("A static brochure for a bakery").compliance).toBeUndefined();
  });
  test("each rule is written for the build", () => {
    const p = { scale: "small", tenancy: "single", compliance: "dpdp,ccpa,lgpd,coppa", cloud: "azure" };
    const text = profileRules(p).join("\n");
    for (const w of ["DPDP Act", "CCPA/CPRA", "LGPD", "Children's data"]) expect(text).toContain(w);
  });
});

describe("what only the owner can do", () => {
  const base = { scale: "small", tenancy: "single", compliance: "none", cloud: "azure" };
  test("always: a lawyer reads the legal text, placeholders replaced, a domain", () => {
    const t = ownerTasks(base, { staticSite: true }).join("\n");
    expect(t).toContain("lawyer");
    expect(t).toContain("placeholder");
    expect(t).toContain("domain");
    expect(t).not.toContain("backup"); // a static site has nothing to restore
  });
  test("an app with a server adds the account, restore test, alerts and email", () => {
    const t = ownerTasks(base).join("\n");
    for (const w of ["azure account", "restore from backup", "alerts", "SPF, DKIM and DMARC"]) expect(t).toContain(w);
  });
  test("each compliance rule adds the human step it cannot automate", () => {
    const t = ownerTasks({ ...base, compliance: "gdpr,pci,hipaa,dpdp" }).join("\n");
    for (const w of ["data processing agreement", "72 hours", "SAQ A", "business associate agreement", "grievance|answers privacy complaints"]) expect(new RegExp(w).test(t)).toBe(true);
  });
});
