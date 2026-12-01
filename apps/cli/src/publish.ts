import { ActionLog, actionKey, type Engine } from "@mvpb/core";
import type { Provider, TokenStore } from "@mvpb/providers-core";
import { join } from "node:path";
import { authEnvForRemote, pushBranch, type GitRunner } from "./push.js";
import { hasCiWorkflow, requiredCheckContext, type CiMode } from "./scaffold.js";

export interface PublishResult {
  status: "merged" | "waiting" | "failed";
  detail: string;
  url?: string;
}

export interface PublishDeps {
  root: string;
  engine: Engine;
  provider: Provider;
  store: TokenStore;
  git: GitRunner;
}

interface FolderPublish {
  /** Namespaces the idempotency log: "publish-design" or "handover". */
  key: string;
  branch: string;
  commitMessage: string;
  prTitle: string;
  prBody: string;
  /** The word in the success message, e.g. "Design merged". */
  mergedLabel: string;
  /** Called once the PR is merged and the local main is up to date. */
  finish: () => void;
}

/**
 * Put the spec folder's changes into the spec location through a branch and PR (main is protected),
 * wait for the required check, merge, and sync the local main. Safe to run repeatedly: every run
 * does the next thing that is still outstanding, so it doubles as the "check again" command.
 */
async function publishFolder(i: PublishDeps, o: FolderPublish): Promise<PublishResult> {
  const state = i.engine.state;
  const layout = String(state.setup["layout"]);
  const role = layout === "separate" ? "spec" : "main";
  const repos = state.setup["repos"] as Record<string, { owner: string; name: string; dir: string }> | undefined;
  const repo = repos?.[role];
  const openspec = String(state.setup["openspecDir"] ?? "");
  if (!repo || !openspec.startsWith(`${repo.dir}/`)) throw new Error("Setup has not been applied; run mvpb setup apply.");
  const ref = { owner: repo.owner, name: repo.name };
  const dir = join(i.root, repo.dir);
  const rel = openspec.slice(repo.dir.length + 1);
  const log = new ActionLog(i.root);
  const key = (a: string) => actionKey(state.buildId, o.key, a);
  const must = async (args: string[], env?: NodeJS.ProcessEnv) => {
    const r = await i.git(args, { cwd: dir, ...(env ? { env } : {}) });
    if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || r.stdout).trim()}`);
    return r;
  };

  // 1. branch, commit, push (once)
  await log.once(key("branch"), async () => {
    const login = (await i.provider.currentUser()).login;
    await must(["checkout", "-B", o.branch]);
    await must(["add", "--", rel]);
    const staged = await i.git(["diff", "--cached", "--quiet"], { cwd: dir });
    if (staged.code !== 0) {
      const email = await i.git(["config", "user.email"], { cwd: dir });
      const identity = email.stdout.trim() ? [] : ["-c", `user.name=${login}`, "-c", `user.email=${login}@users.noreply.github.com`];
      await must([...identity, "commit", "-m", o.commitMessage]);
    }
    const pushed = await pushBranch({ repoDir: dir, store: i.store, git: i.git });
    if (!pushed.ok) throw new Error(`Could not push ${o.branch}: ${pushed.output}`);
    return o.branch;
  });

  // 2. the PR (found, not recreated, after a crash)
  const existing = await i.provider.findOpenPullRequest(ref, o.branch);
  const recorded = log.get(key("pr"));
  let pr = existing ?? (recorded ? await i.provider.getPullRequest(ref, Number(recorded)) : undefined);
  if (!pr) {
    pr = await i.provider.createPullRequest(ref, { head: o.branch, base: "main", title: o.prTitle, body: o.prBody });
    log.record(key("pr"), String(pr.number));
  }

  if (pr.state === "closed") return { status: "failed", detail: `${pr.url} was closed without merging. Reopen it or ask the user how to proceed.`, url: pr.url };

  if (pr.state === "open") {
    // 3. the required check
    const ciMode: CiMode = state.setup["ciMode"] === "mvpb-checks" ? "mvpb-checks" : "actions";
    // the design PR of a new project has no CI yet: there is no check to wait for, so it must not wait
    const context = role === "spec" || !hasCiWorkflow(dir) ? undefined : requiredCheckContext(ciMode);
    if (context) {
      const got = (await i.provider.getStatuses(ref, pr.headSha))[context.toLowerCase()];
      if (got === "failure" || got === "error") {
        return { status: "failed", detail: `The required check "${context}" failed on ${pr.url}. Open it, fix the cause on the ${o.branch} branch, push with mvpb push, then run the command again.`, url: pr.url };
      }
      if (got !== "success") {
        const hint = ciMode === "mvpb-checks" ? ` Run: mvpb checks --post --repo ${repo.dir}  then run the command again.` : " Run the command again in a minute.";
        return { status: "waiting", detail: `Waiting for the required check "${context}" on ${pr.url}.${hint}`, url: pr.url };
      }
    }
    // 4. merge
    try {
      await i.provider.mergePullRequest(ref, pr.number);
    } catch (e) {
      return { status: "waiting", detail: `The PR cannot be merged yet: ${(e as Error).message}`, url: pr.url };
    }
  }

  // 5. bring the local main up to date, then move on
  const { env } = await authEnvForRemote((await must(["remote", "get-url", "origin"])).stdout.trim(), i.store);
  await must(["checkout", "main"]);
  await must(["fetch", "origin"], env);
  await must(["merge", "--ff-only", "origin/main"]);
  o.finish();
  return { status: "merged", detail: `${o.mergedLabel}: ${pr.url}`, url: pr.url };
}

export async function publishDesign(i: PublishDeps): Promise<PublishResult> {
  const state = i.engine.state;
  if (state.step !== "publish-design") throw new Error(`Nothing to publish at step "${state.step}".`);
  return publishFolder(i, {
    key: "publish-design",
    branch: "mvpb/design",
    commitMessage: "docs: design and plan review",
    prTitle: "docs: design and plan review",
    prBody: "The design artifacts the user approved, with the reviewer's findings. Opened by MVP Builder.",
    mergedLabel: "Design merged",
    finish: () => i.engine.completeCliStep("publish-design"),
  });
}

/** The last PR: every planning artifact (stories, reviews, test report, traceability, handover) joins the spec location. */
export async function publishHandover(i: PublishDeps): Promise<PublishResult> {
  const state = i.engine.state;
  if (state.step !== "handover") throw new Error(`Handover starts after the final review (step: ${state.step}).`);
  return publishFolder(i, {
    key: "handover",
    branch: "mvpb/handover",
    commitMessage: "docs: handover report, reviews and test results",
    prTitle: "docs: handover report, reviews and test results",
    prBody: "The handover report, the stories, every review, the final test report and the traceability matrix. Opened by MVP Builder.",
    mergedLabel: "Handover merged",
    finish: () => i.engine.completeBuild(),
  });
}
