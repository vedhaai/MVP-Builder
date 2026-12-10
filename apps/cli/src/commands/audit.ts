import { join } from "node:path";
import { runGit } from "@mvpb/providers-core";
import { fullProfile, parseSpec } from "@mvpb/core";
import { existsSync, readFileSync } from "node:fs";
import { auditRepo, renderAudit } from "../audit.js";
import { print, type CommandEnv } from "./env.js";

export function registerAuditCommands({ program, ctx, svc, eng }: CommandEnv): void {
  program
    .command("audit")
    .description("Check the built project for the basics: no leaked secrets, repo files, and the privacy and data-rights items the profile calls for. Plain words, no grades")
    .option("--json", "machine-readable output")
    .action(async (o: { json?: boolean }) => {
      const state = eng().state;
      const repos = (state.setup["repos"] ?? {}) as Record<string, { name: string; dir: string }>;
      const codeRepos = Object.entries(repos).filter(([role]) => role !== "spec");
      if (codeRepos.length === 0) throw new Error("There is no repository to audit yet. Audit runs after setup.");
      const profile = fullProfile({ scale: String(state.setup["scale"] ?? ""), tenancy: String(state.setup["tenancy"] ?? ""), compliance: String(state.setup["compliance"] ?? ""), cloud: String(state.setup["cloud"] ?? "") });
      const git = svc().git ?? runGit;
      const byRepo = [];
      for (const [role, r] of codeRepos) {
        const checks = await auditRepo({ dir: join(ctx.root, r.dir), profile, staticSite: String(state.setup["backend"]) === "none" || role === "web", git });
        byRepo.push({ repo: r.name, checks });
      }
      const specFile = join(ctx.root, String(state.setup["openspecDir"] ?? "openspec"), "product-spec.json");
      const title = (existsSync(specFile) ? parseSpec(readFileSync(specFile, "utf8")).spec?.name : undefined) ?? String(state.setup["name"] ?? "this project");
      const failedNeeded = byRepo.some((r) => r.checks.some((c) => c.level === "needed" && !c.ok));
      print(ctx, !!o.json, { title, repos: byRepo }, renderAudit(title, byRepo));
      if (failedNeeded) process.exitCode = 1;
    });
}
