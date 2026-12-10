import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runGit } from "@mvpb/providers-core";
import { auditRepo, renderAudit } from "../src/audit.js";

const STRIPE = "sk_" + "live_" + "a1B2c3D4e5F6g7H8i9J0k1L2";
let dir: string;
const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "pipe" });
const put = (files: Record<string, string>) => {
  for (const [f, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), c);
  }
  g("add", "-A");
  g("commit", "-qm", "c");
};
const none = { scale: "small", tenancy: "single", compliance: "none", cloud: "azure" };
const run = (over: Partial<typeof none> = {}, staticSite = false) => auditRepo({ dir, profile: { ...none, ...over }, staticSite, git: runGit });
const by = (cs: Awaited<ReturnType<typeof run>>, id: string) => cs.find((c) => c.id === id)!;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mvpb-audit-"));
  g("init", "-q", "-b", "main");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("mvpb audit: measured from the files and the history", () => {
  test("a bare repo is missing the basics and says what to do", async () => {
    put({ "index.js": "console.log(1)\n" });
    const cs = await run();
    expect(by(cs, "readme").ok).toBe(false);
    expect(by(cs, "ci").ok).toBe(false);
    expect(by(cs, "readme").fix).toContain("README.md");
    expect(cs.find((c) => c.id === "privacy-policy")).toBeUndefined(); // no personal data in the profile: not asked
    expect(cs.find((c) => c.id === "delete-account")).toBeUndefined();
  });
  test("a tidy repo passes what is needed", async () => {
    put({ "README.md": "# x\n", ".gitignore": ".env\n.env.*\n!.env.example\n", ".env.example": "A=\n", "mvpb.json": "{}\n", "docs/runbook.md": "r\n", ".github/workflows/ci.yml": "name: ci\n" });
    const cs = await run();
    expect(cs.filter((c) => c.level === "needed" && !c.ok)).toEqual([]);
  });
  test("a static site is not asked for a runbook or .env.example", async () => {
    put({ "README.md": "# x\n" });
    const cs = await run({}, true);
    expect(cs.find((c) => c.id === "runbook")).toBeUndefined();
    expect(cs.find((c) => c.id === "env-example")).toBeUndefined();
  });
  test("a leaked key is found in history even after it was removed, and is never printed", async () => {
    put({ "a.ts": `const k = "${STRIPE}";\n` });
    put({ "a.ts": "const k = process.env.K;\n" });
    const c = by(await run(), "secrets-history");
    expect(c.ok).toBe(false);
    expect(JSON.stringify(c)).not.toContain(STRIPE);
    expect(c.detail).toContain("Stripe key");
  });
  test("a tracked .env fails, an ignored one is fine", async () => {
    put({ ".env": "A=1\n", ".gitignore": "node_modules/\n" });
    const cs = await run();
    expect(by(cs, "secrets-tracked").ok).toBe(false);
    expect(by(cs, "secrets-ignored").ok).toBe(false);
  });
  test("with GDPR on: needs compliance.md, a privacy policy and the data-rights code", async () => {
    put({ "README.md": "# x\n", "src/app.ts": "export const x = 1;\n" });
    let cs = await run({ compliance: "gdpr" });
    for (const id of ["compliance-doc", "privacy-policy", "delete-account", "export-data"]) expect(by(cs, id).ok, id).toBe(false);
    put({ "docs/compliance.md": "c\n", "docs/legal/privacy-policy.md": "p\n", "src/account.ts": "export function deleteAccount() {}\nexport function exportData() {}\n" });
    cs = await run({ compliance: "gdpr" });
    for (const id of ["compliance-doc", "privacy-policy", "delete-account", "export-data"]) expect(by(cs, id).ok, id).toBe(true);
  });
  test("the report is plain: counts, no grades, no secrets, a to-do list that puts needed first", async () => {
    put({ "a.ts": `const k = "${STRIPE}";\n` });
    const text = renderAudit("Demo", [{ repo: "demo", checks: await run() }]);
    expect(text).toContain("not a security or legal certification");
    expect(text).toMatch(/Needed: \d+ of \d+\./);
    expect(text).toContain("To do, most important first:");
    expect(text).not.toMatch(/\b[A-F]\b grade|Grade/);
    expect(text).not.toContain(STRIPE);
    const firstTodo = text.split("\n").find((l) => /^1\. /.test(l))!;
    expect(firstTodo).not.toContain("(nice to have)");
  });
});
