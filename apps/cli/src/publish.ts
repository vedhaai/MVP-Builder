import { ActionLog, actionKey, type Engine } from "@mvpb/core";
import type { Provider, TokenStore } from "@mvpb/providers-core";
import { join } from "node:path";
import { authEnvForRemote, pushBranch, type GitRunner } from "./push.js";
import { requiredCheckContext, type CiMode } from "./scaffold.js";

export interface PublishResult {
  status: "merged" | "waiting" | "failed";
  detail: string;
  url?: string;
}

const BRANCH = "mvpb/design";

/**
 * Put the approved design into the spec location through a branch and PR (main is protected),
 * wait for the required check, merge, and sync the local main. Safe to run repeatedly: every
 * run does the next thing that is still outstanding, so it doubles as the "check again" command.
 */
export async function publishDesign(i: {
  root: string;
  engine: Engine;
  provider: Provider;
  store: TokenStore;
  git: GitRunner;
}): Promise<PublishResult> {
  const state = i.engine.state;
  if (state.step !== "publish-design") {
    throw new Error(`Nothing to publish at step "${state.step}".`);
  }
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
  const key = (a: string) => actionKey(state.buildId, "publish-design", a);
  const must = async (args: string[], env?: NodeJS.ProcessEnv) => {
    const r = await i.git(args, { cwd: dir, ...(env ? { env } : {}) });
    if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || r.stdout).trim()}`);
    return r;
  };

  // 1. branch, commit, push (once)
  await log.once(key("branch"), async () => {
    const login = (await i.provider.currentUser()).login;
    await must(["checkout", "-B", BRANCH]);
    await must(["add", "--", rel]);
    const email = await i.git(["config", "user.email"], { cwd: dir });
    const identity = email.stdout.trim() ? [] : ["-c", `user.name=${login}`, "-c", `user.email=${login}@users.noreply.github.com`];
    await must([...identity, "commit", "-m", "docs: design and plan review"]);
    const pushed = await pushBranch({ repoDir: dir, store: i.store, git: i.git });
    if (!pushed.ok) throw new Error(`Could not push ${BRANCH}: ${pushed.output}`);
    return BRANCH;
  });

  // 2. the PR (found, not recreated, after a crash)
  const existing = await i.provider.findOpenPullRequest(ref, BRANCH);
  const recorded = log.get(key("pr"));
  let pr = existing ?? (recorded ? await i.provider.getPullRequest(ref, Number(recorded)) : undefined);
  if (!pr) {
    pr = await i.provider.createPullRequest(ref, {
      head: BRANCH,
      base: "main",
      title: "docs: design and plan review",
      body: "The design artifacts the user approved, with the reviewer's findings. Opened by MVP Builder.",
    });
    log.record(key("pr"), String(pr.number));
  }

  if (pr.state === "closed") return { status: "failed", detail: `${pr.url} was closed without merging. Reopen it or ask the user how to proceed.`, url: pr.url };

  if (pr.state === "open") {
    // 3. the required check
    const ciMode: CiMode = state.setup["ciMode"] === "mvpb-checks" ? "mvpb-checks" : "actions";
    const context = role === "spec" ? undefined : requiredCheckContext(ciMode);
    if (context) {
      const got = (await i.provider.getStatuses(ref, pr.headSha))[context.toLowerCase()];
      if (got === "failure" || got === "error") {
        return { status: "failed", detail: `The required check "${context}" failed on ${pr.url}. Open it, fix the cause on the ${BRANCH} branch, push with mvpb push, then run mvpb publish again.`, url: pr.url };
      }
      if (got !== "success") {
        const hint = ciMode === "mvpb-checks" ? ` Run: mvpb checks --post --repo ${repo.dir}  then mvpb publish.` : " Run mvpb publish again in a minute.";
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
  i.engine.completeCliStep("publish-design");
  return { status: "merged", detail: `Design merged: ${pr.url}`, url: pr.url };
}
