import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Engine, type Measurement, type Story } from "@mvpb/core";
import { ProviderError, redact, type Provider, type TokenStore } from "@mvpb/providers-core";
import {
  analyzeIntegrity,
  isConfigFile,
  isSnapshot,
  isTestFile,
  judgeIntegrity,
  parseMvpbConfig,
  runChecks,
  summarize,
  type CommandRunner,
  type FileChange,
  type IntegrityFlag,
} from "@mvpb/verify";
import { authEnvForRemote, pushBranch, type GitRunner } from "./push.js";
import { hasCiWorkflow, requiredCheckContext, type CiMode } from "./scaffold.js";
import { TOOL_OUTPUT } from "./workspace.js";

export interface StoryDeps {
  root: string;
  engine: Engine;
  provider: Provider;
  store: TokenStore;
  git: GitRunner;
  run?: CommandRunner;
}

interface RepoInfo {
  role: string;
  owner: string;
  name: string;
  dir: string;
  abs: string;
}

// API before web: the contract lands before its consumer
const MERGE_ORDER = ["api", "web", "main", "spec"];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40).replace(/-$/, "");
export const branchFor = (s: Story): string => `mvpb/${s.id}-${slug(s.title) || "story"}`;

function reposFor(d: StoryDeps, story: Story): RepoInfo[] {
  const repos = (d.engine.state.setup["repos"] ?? {}) as Record<string, { owner: string; name: string; dir: string }>;
  return story.repos
    .map((role) => {
      const r = repos[role];
      if (!r) throw new Error(`${story.id} targets repo "${role}", which setup did not create.`);
      return { role, owner: r.owner, name: r.name, dir: r.dir, abs: join(d.root, r.dir) };
    })
    .sort((a, b) => MERGE_ORDER.indexOf(a.role) - MERGE_ORDER.indexOf(b.role));
}

async function must(d: StoryDeps, cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const r = await d.git(args, { cwd, ...(env ? { env } : {}) });
  if (r.code !== 0) throw new Error(`git ${args[0]} failed in ${cwd}: ${redact((r.stderr || r.stdout).trim())}`);
  return r.stdout;
}

/**
 * Uncommitted changes in a repo, ignoring the openspec folder: its files (stories, reviews, reports)
 * are written by the planning steps and committed together in the documentation PR at handover.
 */
async function dirtyFiles(d: StoryDeps, r: RepoInfo): Promise<string> {
  const spec = String(d.engine.state.setup["openspecDir"] ?? "");
  const exclude = spec.startsWith(`${r.dir}/`) ? [`:(exclude)${spec.slice(r.dir.length + 1)}`] : [];
  return (await must(d, r.abs, ["status", "--porcelain", "--", ".", ...exclude, ...TOOL_OUTPUT])).trim();
}

async function authFor(d: StoryDeps, cwd: string): Promise<NodeJS.ProcessEnv> {
  const url = (await must(d, cwd, ["remote", "get-url", "origin"])).trim();
  return (await authEnvForRemote(url, d.store)).env;
}

/** Bring a repo's main up to date. The token is injected for this one process only. */
async function syncMain(d: StoryDeps, r: RepoInfo): Promise<void> {
  const env = await authFor(d, r.abs);
  await must(d, r.abs, ["checkout", "main"]);
  await must(d, r.abs, ["fetch", "origin"], env);
  await must(d, r.abs, ["merge", "--ff-only", "origin/main"]);
}

/**
 * Start a story: each repo goes to a fresh main, the baseline SHA is recorded (the guard compares
 * against it), and a story branch is created. Safe to repeat: an existing baseline is kept.
 */
export async function prepareStory(d: StoryDeps, story: Story): Promise<{ branch: string; repoState: Story["repoState"] }> {
  const branch = branchFor(story);
  const repoState: Story["repoState"] = { ...story.repoState };
  for (const r of reposFor(d, story)) {
    if (!repoState[r.role]) {
      const dirty = await dirtyFiles(d, r);
      if (dirty) throw new Error(`${r.dir} has uncommitted changes. Commit or discard them before starting ${story.id}.`);
      await syncMain(d, r);
      const baselineSha = (await must(d, r.abs, ["rev-parse", "HEAD"])).trim();
      const exists = (await d.git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: r.abs })).code === 0;
      await must(d, r.abs, exists ? ["checkout", branch] : ["checkout", "-b", branch]);
      repoState[r.role] = { baselineSha };
    } else {
      const current = (await must(d, r.abs, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
      if (current !== branch) await must(d, r.abs, ["checkout", branch]);
    }
  }
  return { branch, repoState };
}

async function collectChanges(d: StoryDeps, r: RepoInfo, baseline: string): Promise<FileChange[]> {
  const ns = await must(d, r.abs, ["-c", "core.quotepath=false", "diff", "--name-status", "-M", "--no-color", baseline, "HEAD"]);
  const out: FileChange[] = [];
  for (const line of ns.split("\n").filter(Boolean)) {
    const parts = line.split("\t");
    const code = parts[0]![0]!;
    const status = code === "R" ? "R" : (code as "A" | "M" | "D");
    const oldPath = code === "R" ? parts[1] : undefined;
    const path = code === "R" ? parts[2]! : parts[1]!;
    const relevant = [path, oldPath ?? ""].some((p) => isTestFile(p) || isConfigFile(p) || isSnapshot(p)) || /(^|\/)package\.json$/.test(path);
    if (!relevant) continue;
    const show = async (ref: string, p: string) => {
      const res = await d.git(["show", `${ref}:${p}`], { cwd: r.abs });
      return res.code === 0 ? res.stdout : undefined;
    };
    const before = status === "A" ? undefined : await show(baseline, oldPath ?? path);
    const after = status === "D" ? undefined : await show("HEAD", path);
    const diff = await must(d, r.abs, ["diff", "-U0", "--no-color", baseline, "HEAD", "--", ...(oldPath ? [oldPath, path] : [path])]);
    const lines = diff.split("\n");
    const prefix = `${r.dir}/`;
    out.push({
      path: `${prefix}${path}`,
      ...(oldPath ? { oldPath: `${prefix}${oldPath}` } : {}),
      status,
      ...(before !== undefined ? { before } : {}),
      ...(after !== undefined ? { after } : {}),
      added: lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1)),
      removed: lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).map((l) => l.slice(1)),
    });
  }
  return out;
}

const tail = (s: string, n = 2500) => (s.length > n ? `…${s.slice(-n)}` : s);

const integrityDir = (root: string) => join(root, ".mvpb", "integrity");

async function mergePhase(d: StoryDeps, story: Story, repos: RepoInfo[], repoState: Story["repoState"], ciMode: CiMode): Promise<Measurement> {
  const updates = { repoState };
  const prs = [];
  for (const r of repos) {
    const n = repoState[r.role]?.prNumber;
    const pr = n ? await d.provider.getPullRequest({ owner: r.owner, name: r.name }, n) : undefined;
    if (!pr) return { passed: false, detail: `The pull request for ${r.dir} is missing. Run mvpb done ${story.id} again after mvpb push.`, updates };
    prs.push({ r, pr });
  }
  const closed = prs.find((p) => p.pr.state === "closed");
  if (closed) return { passed: false, detail: `${closed.pr.url} was closed without merging. Reopen it or push a new branch.`, updates };

  const open = prs.filter((p) => p.pr.state === "open");
  const pending: string[] = [];
  for (const { r, pr } of open) {
    if (r.role === "spec") continue; // the spec repo has no CI
    if (!hasCiWorkflow(r.abs)) continue; // no workflow yet (the scaffold story writes it): no check to wait for
    const ctx = requiredCheckContext(ciMode);
    const got = (await d.provider.getStatuses({ owner: r.owner, name: r.name }, pr.headSha))[ctx.toLowerCase()];
    if (got === "failure" || got === "error") {
      // the agent cannot open GitHub: bring the failure to it
      let why = "";
      try {
        why = (await d.provider.failureDetails?.({ owner: r.owner, name: r.name }, pr.headSha)) ?? "";
      } catch {
        why = "";
      }
      return {
        passed: false,
        detail: `The required check "${ctx}" failed on ${pr.url}. ${why ? `What CI reported:\n${redact(why)}\n` : "Open the PR to read the failure. "}Fix it on branch ${pr.headBranch}, then mvpb done ${story.id} again.`,
        updates,
      };
    }
    if (got !== "success") pending.push(`${ctx} on ${pr.url}`);
  }
  if (pending.length > 0) {
    return { passed: true, status: "in_review", detail: `Waiting for CI: ${pending.join(", ")}. Run mvpb done ${story.id} again in a minute.`, updates };
  }

  for (const { r, pr } of open) {
    try {
      await d.provider.mergePullRequest({ owner: r.owner, name: r.name }, pr.number);
    } catch (e) {
      if (!(e instanceof ProviderError) || e.code !== "conflict") throw e;
      if (!/conflict|not mergeable|out of date|behind|rebase/i.test(e.message)) {
        return { passed: true, status: "in_review", detail: `${pr.url} cannot be merged yet: ${e.message}`, updates };
      }
      // main moved: rebase the story branch on it, push, and measure again
      const env = await authFor(d, r.abs);
      await must(d, r.abs, ["fetch", "origin"], env);
      const rebased = await d.git(["rebase", "origin/main"], { cwd: r.abs });
      if (rebased.code !== 0) {
        await d.git(["rebase", "--abort"], { cwd: r.abs });
        return { passed: false, detail: `${r.dir} has merge conflicts with main. Rebase ${pr.headBranch} on origin/main by hand, resolve them, commit, then mvpb done ${story.id}.`, updates };
      }
      const pushed = await pushBranch({ repoDir: r.abs, store: d.store, git: d.git, forceWithLease: true });
      if (!pushed.ok) throw new Error(`Could not push the rebased branch: ${pushed.output}`);
      return { passed: true, status: "waiting", detail: `${r.dir} was rebased on main and pushed. Run mvpb done ${story.id} again to re-measure.`, updates: { ...updates, status: "in_progress" } };
    }
  }
  for (const { r } of open) {
    try {
      await syncMain(d, r);
    } catch {
      // the next story starts by syncing main again; a stale local main is not a failed story
    }
    // once main carries the CI workflow, make its check a requirement for every later merge
    if (r.role !== "spec" && hasCiWorkflow(r.abs)) {
      await d.provider.updateRequiredChecks({ owner: r.owner, name: r.name }, [requiredCheckContext(ciMode)]).catch(() => undefined);
    }
  }
  for (const { r } of prs.filter((p) => p.pr.state === "merged")) await syncMain(d, r).catch(() => undefined);
  return { passed: true, status: "merged", detail: `Merged: ${prs.map((p) => p.pr.url).join(", ")}`, updates };
}

/**
 * Finish a story, measured by the CLI and the provider, never by the agent's word:
 * clean tree and commits -> test-integrity guard -> mvpb.json checks -> push -> PR -> the
 * provider's required check -> merge. Re-running it is how a story in review is checked again.
 */
export async function measureStory(d: StoryDeps, story: Story): Promise<Measurement> {
  const state = d.engine.state;
  const ciMode: CiMode = state.setup["ciMode"] === "mvpb-checks" ? "mvpb-checks" : "actions";
  const repos = reposFor(d, story);
  const repoState: Story["repoState"] = { ...story.repoState };
  let updates: Partial<Story> = { repoState };

  if (story.status === "in_review") return mergePhase(d, story, repos, repoState, ciMode);

  // 1. ready: a story branch with committed work
  for (const r of repos) {
    const base = repoState[r.role]?.baselineSha;
    if (!base || !story.branch) return { passed: true, status: "waiting", detail: `${story.id} was not started by the CLI. Run mvpb next.` };
    if (await dirtyFiles(d, r)) {
      return { passed: true, status: "waiting", detail: `${r.dir} has uncommitted changes. Commit them (git add -A, git commit) and run mvpb done ${story.id} again.` };
    }
    const current = (await must(d, r.abs, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    if (current !== story.branch) return { passed: true, status: "waiting", detail: `${r.dir} is on ${current}, not ${story.branch}. Check out the story branch.` };
    if (Number((await must(d, r.abs, ["rev-list", "--count", `${base}..HEAD`])).trim()) < 1) {
      return { passed: true, status: "waiting", detail: `${story.branch} has no commits in ${r.dir} yet.` };
    }
  }

  // 2. the test-integrity guard, against the baseline recorded at story start
  const flags: IntegrityFlag[] = [];
  for (const r of repos) flags.push(...analyzeIntegrity(await collectChanges(d, r, repoState[r.role]!.baselineSha)));
  const flagsPath = join(integrityDir(d.root), `${story.id}.flags.json`);
  const reviewPath = join(integrityDir(d.root), `${story.id}.review.json`);
  mkdirSync(integrityDir(d.root), { recursive: true });
  if (flags.length > 0) writeFileSync(flagsPath, JSON.stringify({ storyId: story.id, flags }, null, 2));
  const verdict = judgeIntegrity(flags, story.id, existsSync(reviewPath) ? readFileSync(reviewPath, "utf8") : undefined);
  if (verdict.kind === "needs-review") {
    return {
      passed: true,
      status: "waiting",
      detail: `Test-integrity flags stop automatic passing:\n${flags.map((f) => `- ${f.id}: ${f.detail}`).join("\n")}\n${verdict.reason}\nHave the mvpb-reviewer subagent (fresh context) read ${flagsPath} and the diff, then write ${reviewPath} as {"checkpoint":"story","storyId":"${story.id}","summary":"...","decisions":[{"flag":"<id>","accepted":true|false,"reason":"..."}]} with a decision and written reason for EVERY flag. Then run mvpb done ${story.id} again.`,
    };
  }
  if (verdict.kind === "rejected") {
    renameSync(reviewPath, join(integrityDir(d.root), `${story.id}.review.rejected-${Date.now()}.json`));
    return { passed: false, detail: `${verdict.reason}. Undo those changes (restore the tests and configuration), commit, and run mvpb done ${story.id} again.`, updates: { integrity: { flags, decisions: [] } } };
  }
  if (flags.length > 0 && verdict.kind === "accepted") updates = { ...updates, integrity: { flags, decisions: verdict.decisions } };

  // 3. the checks, run by the CLI in each repo
  const summaries: string[] = [];
  for (const r of repos) {
    const file = join(r.abs, "mvpb.json");
    if (!existsSync(file)) return { passed: false, detail: `${r.dir} has no mvpb.json, so nothing can be measured.`, updates };
    const cfg = parseMvpbConfig(readFileSync(file, "utf8"));
    if (!cfg.config) return { passed: false, detail: `${r.dir}/mvpb.json is invalid: ${cfg.errors.join("; ")}`, updates };
    const report = await runChecks(cfg.config, { cwd: r.abs, withServices: true, ...(d.run ? { run: d.run } : {}) });
    summaries.push(`${r.dir}: ${report.tests.unit ? `${report.tests.unit.passed}/${report.tests.unit.total} unit` : "no unit results"}${report.tests.e2e ? `, ${report.tests.e2e.passed}/${report.tests.e2e.total} e2e` : ""}`);
    if (!report.ok) {
      const failing = report.steps.find((s) => !s.ok);
      return { passed: false, detail: `${r.dir}: checks failed.\n${summarize(report)}\n--- ${failing?.name} output ---\n${tail(failing?.outputTail ?? "")}`, updates };
    }
  }

  // 4. push (the only way code reaches the remote) and open the PRs
  const issueRepo = (state.setup["repos"] as Record<string, { owner: string; name: string }>)[String(state.setup["layout"]) === "separate" ? "spec" : "main"]!;
  for (const r of repos) {
    const pushed = await pushBranch({ repoDir: r.abs, store: d.store, git: d.git });
    if (!pushed.ok) throw new Error(`Could not push ${story.branch}: ${pushed.output}`);
    const ref = { owner: r.owner, name: r.name };
    const headSha = (await must(d, r.abs, ["rev-parse", "HEAD"])).trim();
    const closes = story.externalId ? `Closes ${issueRepo.owner === r.owner && issueRepo.name === r.name ? "" : `${issueRepo.owner}/${issueRepo.name}`}#${story.externalId}` : "";
    const body = [
      closes, "", `**${story.id}: ${story.title}**`, "", "Tasks:", ...story.acceptance.map((a) => `- [ ] ${a}`), "",
      `Measured by MVP Builder: ${summaries.join("; ")}.`,
      ...(updates.integrity?.decisions.length ? ["", "Test-integrity flags accepted by the reviewer:", ...updates.integrity.decisions.map((x) => `- ${x.flag}: ${x.reason}`)] : []),
    ].join("\n");
    const pr = (await d.provider.findOpenPullRequest(ref, story.branch!)) ?? (await d.provider.createPullRequest(ref, { head: story.branch!, base: "main", title: `${story.id}: ${story.title}`, body }));
    repoState[r.role] = { ...repoState[r.role]!, prNumber: pr.number, prUrl: pr.url, headSha };
    if (ciMode === "mvpb-checks" && r.role !== "spec") {
      // no hosted CI: the CLI's own measurement is the required check
      await d.provider.postStatus(ref, pr.headSha, "success", "mvpb/checks", `Passed: ${summaries.join("; ")}`.slice(0, 140));
    }
  }

  // 5. the provider's required check, then merge
  const merged = await mergePhase(d, story, repos, repoState, ciMode);
  return { ...merged, updates: { ...updates, ...merged.updates, repoState } };
}
