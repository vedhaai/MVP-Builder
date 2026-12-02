import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runGit } from "@mvpb/providers-core";
import { parseGitHubRemote } from "@mvpb/provider-github";
import { parseMvpbConfig, runChecks, summarize } from "@mvpb/verify";
import type { CommandEnv } from "./env.js";

export function registerChecksCommands({ program, ctx, svc }: CommandEnv): void {
  program
    .command("checks")
    .description("Run the repo's mvpb.json checks (the verdict is measured here, not reported by the agent)")
    .option("--repo <dir>", "repo folder (default: current folder)")
    .option("--post", "post the result as the mvpb/checks status on the current commit")
    .option("--skip-e2e", "skip the end-to-end tests")
    .option("--no-services", "do not start local services such as the database")
    .action(async (o: { repo?: string; post?: boolean; skipE2e?: boolean; services: boolean }) => {
      const s = svc();
      const dir = o.repo ? resolve(ctx.root, o.repo) : ctx.root;
      const file = join(dir, "mvpb.json");
      if (!existsSync(file)) throw new Error(`No mvpb.json in ${dir}. Run this inside a repo folder.`);
      const parsedConfig = parseMvpbConfig(readFileSync(file, "utf8"));
      if (!parsedConfig.config) throw new Error(`mvpb.json is invalid:\n- ${parsedConfig.errors.join("\n- ")}`);

      const git = s.git ?? runGit;
      let post: { repo: { owner: string; name: string }; sha: string; token: string } | undefined;
      if (o.post) {
        const remote = (await git(["remote", "get-url", "origin"], { cwd: dir })).stdout.trim();
        const repo = parseGitHubRemote(remote);
        const sha = (await git(["rev-parse", "HEAD"], { cwd: dir })).stdout.trim();
        const token = await s.store.get("github");
        if (!repo || !sha) throw new Error("--post needs a GitHub repo with a commit.");
        if (!token) throw new Error("Not signed in. Run: mvpb login github");
        post = { repo, sha, token };
        await s.providerFor(token).postStatus(repo, sha, "pending", "mvpb/checks", "Running checks");
      }

      const report = await runChecks(parsedConfig.config, {
        cwd: dir,
        ...(s.runCommand ? { run: s.runCommand } : {}),
        withServices: o.services,
        ...(o.skipE2e ? { skipE2e: true } : {}),
      });
      ctx.out(summarize(report));
      for (const step of report.steps.filter((x) => !x.ok)) ctx.out(`--- ${step.name} output (tail) ---\n${step.outputTail}`);
      if (post) {
        const t = report.tests;
        const desc = report.ok
          ? `Passed: ${t.unit?.passed ?? 0} unit, ${t.e2e?.passed ?? 0} e2e`
          : `Failed at ${report.steps.find((x) => !x.ok)?.name ?? "checks"}`;
        await s.providerFor(post.token).postStatus(post.repo, post.sha, report.ok ? "success" : "failure", "mvpb/checks", desc);
        ctx.out(`Posted mvpb/checks = ${report.ok ? "success" : "failure"} on ${post.sha.slice(0, 7)}.`);
      }
      if (!report.ok) process.exitCode = 1;
    });
}
