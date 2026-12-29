import { Octokit } from "octokit";
import {
  ProviderError,
  withRetry,
  type BoardRef,
  type CheckState,
  type Owner,
  type Permission,
  type Provider,
  type ProtectResult,
  type PullRequest,
  type Repo,
  type WorkItem,
  type WorkflowRun,
  type WorkItemInput,
  type WorkItemKind,
  type WorkItemPatch,
  type WorkItemState,
  type RepoRef,
  type RetryOptions,
} from "@mvpb/providers-core";

interface HttpError {
  status?: number;
  message?: string;
  response?: { headers?: Record<string, string | undefined>; data?: { message?: string } };
}

function mapError(e: unknown): unknown {
  const err = e as HttpError;
  if (typeof err?.status !== "number") {
    // no HTTP status at all: the network is down, DNS failed, or the connection dropped
    const msg = e instanceof Error ? `${e.message} ${(e as { cause?: { code?: string } }).cause?.code ?? ""}` : "";
    return e instanceof TypeError || /fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket|network/i.test(msg)
      ? new ProviderError("unavailable", msg.trim() || "network error")
      : e;
  }
  const h = err.response?.headers ?? {};
  const msg = err.response?.data?.message ?? err.message ?? `HTTP ${err.status}`;
  const retryAfter = h["retry-after"];
  const reset = h["x-ratelimit-reset"];
  const limited = err.status === 429 || (err.status === 403 && (h["x-ratelimit-remaining"] === "0" || retryAfter !== undefined));
  if (limited) {
    const ms = retryAfter !== undefined ? Number(retryAfter) * 1000 : reset ? Math.max(0, Number(reset) * 1000 - Date.now()) : undefined;
    return new ProviderError("rate_limited", msg, ms);
  }
  if (err.status === 401) return new ProviderError("auth", "GitHub rejected the token. Run mvpb login github.");
  if (err.status === 403) return new ProviderError("forbidden", msg);
  if (err.status === 404) return new ProviderError("not_found", msg);
  // 405 is how a merge is refused while required checks are not passing
  if (err.status === 409 || err.status === 422 || err.status === 405) return new ProviderError("conflict", msg);
  if (err.status >= 500) return new ProviderError("unavailable", msg);
  return e;
}

const gh = (r: RepoRef) => ({ owner: r.owner, repo: r.name });

/** Labels carry the machine-readable identity, so the board can be rebuilt from GitHub alone. */
export const LABEL = {
  managed: "mvpb",
  kind: (k: WorkItemKind) => `mvpb:${k}`,
  id: (cliId: string) => `mvpb-id:${cliId}`,
  state: (s: WorkItemState) => `mvpb-state:${s.replace("_", "-")}`,
  blocked: "mvpb-blocked",
} as const;

const STATE_NAMES: Record<WorkItemState, string[]> = {
  todo: ["Todo", "To do", "Backlog"],
  in_progress: ["In Progress", "In progress"],
  in_review: ["In Review", "In review", "In Progress", "In progress"],
  done: ["Done"],
};

interface IssueLike {
  number: number;
  html_url: string;
  title: string;
  body?: string | null;
  state: string;
  labels: (string | { name?: string })[];
  pull_request?: unknown;
}

const labelNames = (labels: IssueLike["labels"]) => labels.map((l) => (typeof l === "string" ? l : (l.name ?? "")));

function toWorkItem(i: IssueLike): WorkItem | undefined {
  if (i.pull_request) return undefined;
  const names = labelNames(i.labels);
  const kind = (["epic", "feature", "story"] as const).find((k) => names.includes(LABEL.kind(k)));
  const cliId = names.find((n) => n.startsWith("mvpb-id:"))?.slice("mvpb-id:".length);
  if (!kind || !cliId) return undefined;
  const stateLabel = names.find((n) => n.startsWith("mvpb-state:"))?.slice("mvpb-state:".length).replace("-", "_");
  const state = (["todo", "in_progress", "in_review", "done"] as const).find((s) => s === stateLabel) ?? "todo";
  return {
    number: i.number,
    url: i.html_url,
    kind,
    cliId,
    title: i.title,
    body: i.body ?? "",
    state,
    closed: i.state === "closed",
    blocked: names.includes(LABEL.blocked),
  };
}

const ignoreNotFound = (e: unknown): void => {
  if (!(e instanceof ProviderError) || e.code !== "not_found") throw e;
};

const RULESET_NAME = "mvpb: protect main";

/** The rules on main: PRs only, no force pushes or deletion, and the required status checks. */
function mainRules(requiredChecks: string[]): Record<string, unknown>[] {
  const checks = requiredChecks.map((context) => ({ context }));
  return [
    { type: "deletion" },
    { type: "non_fast_forward" },
    { type: "pull_request", parameters: { required_approving_review_count: 0, dismiss_stale_reviews_on_push: false, require_code_owner_review: false, require_last_push_approval: false, required_review_thread_resolution: false } },
    ...(checks.length ? [{ type: "required_status_checks", parameters: { strict_required_status_checks_policy: false, required_status_checks: checks } }] : []),
  ];
}

/** GitHub check run status and conclusion -> the single state the rest of MVP Builder uses. */
export function runState(status: string, conclusion: string | null): CheckState {
  if (status !== "completed") return "pending";
  if (conclusion === "success" || conclusion === "neutral" || conclusion === "skipped") return "success";
  return "failure";
}

export interface GitHubOptions {
  token: string;
  /** Injectable for tests; defaults to global fetch. */
  fetch?: typeof fetch;
  retry?: RetryOptions;
  baseUrl?: string;
}

/** GitHub marks some endpoints "deprecated" in a response header and Octokit prints a line for every call: noise in a long run. */
const quietLog = { debug: () => {}, info: () => {}, warn: (m: string) => { if (!/is deprecated/.test(m)) console.warn(m); }, error: (m: string) => console.error(m) };

export class GitHubProvider implements Provider {
  readonly kind = "github";
  readonly octokit: Octokit;
  private readonly retry: RetryOptions;
  private me?: string;

  constructor(o: GitHubOptions) {
    this.octokit = new Octokit({
      auth: o.token,
      ...(o.baseUrl ? { baseUrl: o.baseUrl } : {}),
      // (the request log below drops the repeated "deprecated" lines)
      // our own retry handles limits, so the throttle and retry plugins stay off
      throttle: { enabled: false },
      retry: { enabled: false },
      request: { log: quietLog, ...(o.fetch ? { fetch: o.fetch } : {}) },
    });
    this.retry = o.retry ?? {};
  }

  private call<T>(fn: () => Promise<T>): Promise<T> {
    return withRetry(async () => {
      try {
        return await fn();
      } catch (e) {
        throw mapError(e);
      }
    }, this.retry);
  }

  async currentUser(): Promise<Owner> {
    const { data } = await this.call(() => this.octokit.rest.users.getAuthenticated());
    this.me = data.login;
    return { login: data.login, type: "user" };
  }

  async listOwners(): Promise<Owner[]> {
    const user = await this.currentUser();
    const orgs = await this.call(() => this.octokit.paginate(this.octokit.rest.orgs.listForAuthenticatedUser, { per_page: 100 }));
    return [user, ...orgs.map((o) => ({ login: o.login, type: "org" as const }))];
  }

  private async isSelf(owner: string): Promise<boolean> {
    if (!this.me) await this.currentUser();
    return owner.toLowerCase() === this.me!.toLowerCase();
  }

  private async orgMembership(org: string) {
    try {
      const { data } = await this.call(() =>
        this.octokit.request("GET /user/memberships/orgs/{org}", { org }),
      );
      return data as { state: string; role: string; permissions?: { can_create_repository?: boolean } };
    } catch (e) {
      if (e instanceof ProviderError && e.code === "not_found") return undefined;
      throw e;
    }
  }

  async canCreateRepo(owner: string): Promise<Permission> {
    if (await this.isSelf(owner)) return { ok: true };
    const m = await this.orgMembership(owner);
    if (!m || m.state !== "active") return { ok: false, reason: `You are not an active member of ${owner}` };
    const can = m.permissions?.can_create_repository ?? m.role === "admin";
    return can ? { ok: true } : { ok: false, reason: `Members of ${owner} are not allowed to create repositories` };
  }

  private async toRepo(data: {
    owner: { login: string };
    name: string;
    html_url: string;
    clone_url: string;
    default_branch: string;
    private: boolean;
  }, emptyHint?: boolean): Promise<Repo> {
    const repo: RepoRef = { owner: data.owner.login, name: data.name };
    return {
      ...repo,
      url: data.html_url,
      cloneUrl: data.clone_url,
      defaultBranch: data.default_branch || "main",
      private: data.private,
      empty: emptyHint ?? (await this.isEmpty(repo)),
    };
  }

  private async isEmpty(repo: RepoRef): Promise<boolean> {
    try {
      await this.call(() => this.octokit.rest.repos.listCommits({ ...gh(repo), per_page: 1 }));
      return false;
    } catch (e) {
      // GitHub answers 409 "Git Repository is empty" before the first commit
      if (e instanceof ProviderError && e.code === "conflict") return true;
      throw e;
    }
  }

  async createRepo(owner: string, name: string, opts: { private?: boolean; description?: string } = {}): Promise<Repo> {
    const body = { name, private: opts.private ?? true, auto_init: false, ...(opts.description ? { description: opts.description } : {}) };
    const { data } = (await this.isSelf(owner))
      ? await this.call(() => this.octokit.rest.repos.createForAuthenticatedUser(body))
      : await this.call(() => this.octokit.rest.repos.createInOrg({ org: owner, ...body }));
    return this.toRepo(data, true);
  }

  async getRepo(owner: string, name: string): Promise<Repo | undefined> {
    try {
      const { data } = await this.call(() => this.octokit.rest.repos.get({ owner, repo: name }));
      return await this.toRepo(data);
    } catch (e) {
      if (e instanceof ProviderError && e.code === "not_found") return undefined;
      throw e;
    }
  }

  /**
   * Prefers a repository ruleset, falls back to classic branch protection. Both can be
   * unavailable (for example private repos on a free plan); that is reported, not hidden.
   */
  async protectMain(repo: RepoRef, opts: { requiredChecks?: string[] } = {}): Promise<ProtectResult> {
    const checks = (opts.requiredChecks ?? []).map((context) => ({ context }));
    const rules = mainRules(opts.requiredChecks ?? []);
    let reason = "";
    try {
      await this.call(() =>
        this.octokit.request("POST /repos/{owner}/{repo}/rulesets", {
          ...gh(repo),
          name: RULESET_NAME,
          target: "branch",
          enforcement: "active",
          conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
          rules,
        } as never),
      );
      return { protected: true, method: "ruleset" };
    } catch (e) {
      if (!(e instanceof ProviderError) || !["forbidden", "not_found", "conflict"].includes(e.code)) throw e;
      reason = e.message;
    }
    try {
      await this.call(() =>
        this.octokit.rest.repos.updateBranchProtection({
          ...gh(repo),
          branch: "main",
          required_status_checks: checks.length ? { strict: false, contexts: [], checks } : null,
          enforce_admins: true,
          required_pull_request_reviews: { required_approving_review_count: 0 },
          restrictions: null,
          allow_force_pushes: false,
          allow_deletions: false,
        }),
      );
      return { protected: true, method: "branch-protection" };
    } catch (e) {
      if (!(e instanceof ProviderError) || !["forbidden", "not_found", "conflict"].includes(e.code)) throw e;
      return { protected: false, method: "none", reason: `${reason}; ${e.message}` };
    }
  }

  /** Update the ruleset this provider created; fall back to classic protection. */
  async updateRequiredChecks(repo: RepoRef, checks: string[]): Promise<ProtectResult> {
    try {
      const { data } = await this.call(() => this.octokit.request("GET /repos/{owner}/{repo}/rulesets", gh(repo) as never));
      const mine = (data as { id: number; name: string }[]).find((r) => r.name === RULESET_NAME);
      if (mine) {
        await this.call(() =>
          this.octokit.request("PUT /repos/{owner}/{repo}/rulesets/{ruleset_id}", {
            ...gh(repo),
            ruleset_id: mine.id,
            name: RULESET_NAME,
            target: "branch",
            enforcement: "active",
            conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
            rules: mainRules(checks),
          } as never),
        );
        return { protected: true, method: "ruleset" };
      }
    } catch (e) {
      if (!(e instanceof ProviderError) || !["forbidden", "not_found"].includes(e.code)) throw e;
    }
    try {
      await this.call(() =>
        this.octokit.request("PATCH /repos/{owner}/{repo}/branches/{branch}/protection/required_status_checks", {
          ...gh(repo),
          branch: "main",
          strict: false,
          checks: checks.map((context) => ({ context })),
        } as never),
      );
      return { protected: true, method: "branch-protection" };
    } catch (e) {
      if (!(e instanceof ProviderError) || !["forbidden", "not_found", "conflict"].includes(e.code)) throw e;
      return { protected: false, method: "none", reason: `main has no rule this tool can update: ${e.message}` };
    }
  }

  async canCreateBoard(owner: string): Promise<Permission> {
    if (await this.isSelf(owner)) return { ok: true };
    const m = await this.orgMembership(owner);
    return m?.state === "active" ? { ok: true } : { ok: false, reason: `You are not an active member of ${owner}` };
  }

  async setRepoVariable(repo: RepoRef, name: string, value: string): Promise<void> {
    try {
      await this.call(() => this.octokit.request("POST /repos/{owner}/{repo}/actions/variables", { ...gh(repo), name, value } as never));
    } catch (e) {
      if (!(e instanceof ProviderError) || e.code !== "conflict") throw e;
      await this.call(() => this.octokit.request("PATCH /repos/{owner}/{repo}/actions/variables/{name}", { ...gh(repo), name, value } as never));
    }
  }

  async deleteRepoVariable(repo: RepoRef, name: string): Promise<void> {
    await this.call(() => this.octokit.request("DELETE /repos/{owner}/{repo}/actions/variables/{name}", { ...gh(repo), name } as never)).catch(ignoreNotFound);
  }

  async ensureEnvironment(repo: RepoRef, name: string): Promise<void> {
    await this.call(() => this.octokit.request("PUT /repos/{owner}/{repo}/environments/{environment_name}", { ...gh(repo), environment_name: name } as never));
  }

  async deleteEnvironment(repo: RepoRef, name: string): Promise<void> {
    await this.call(() => this.octokit.request("DELETE /repos/{owner}/{repo}/environments/{environment_name}", { ...gh(repo), environment_name: name } as never)).catch(ignoreNotFound);
  }

  async dispatchWorkflow(repo: RepoRef, file: string, ref: string): Promise<void> {
    await this.call(() =>
      this.octokit.request("POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches", { ...gh(repo), workflow_id: file, ref } as never),
    );
  }

  async latestWorkflowRun(repo: RepoRef, file: string): Promise<WorkflowRun | undefined> {
    const { data } = await this.call(() =>
      this.octokit.request("GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs", { ...gh(repo), workflow_id: file, per_page: 1 } as never),
    );
    const run = (data as { workflow_runs: { id: number; status: string; conclusion: string | null; html_url: string }[] }).workflow_runs[0];
    if (!run) return undefined;
    return {
      id: run.id,
      status: run.status === "completed" ? "completed" : run.status === "in_progress" ? "in_progress" : "queued",
      conclusion: run.conclusion === "success" ? "success" : run.conclusion === "cancelled" ? "cancelled" : run.conclusion ? "failure" : null,
      url: run.html_url,
    };
  }

  async repoIds(repo: RepoRef): Promise<{ repoId: number; ownerId: number }> {
    const { data } = await this.call(() => this.octokit.rest.repos.get(gh(repo)));
    return { repoId: Number(data.id), ownerId: Number(data.owner.id) };
  }

  async findBoard(repo: RepoRef): Promise<BoardRef | undefined> {
    const res = await this.call(() =>
      this.octokit.graphql<{ repository: { projectsV2: { nodes: { id: string; url: string; title: string }[] } } }>(
        `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { projectsV2(first: 10) { nodes { id url title } } } }`,
        { owner: repo.owner, name: repo.name },
      ),
    );
    const p = res.repository.projectsV2.nodes[0];
    return p ? { id: p.id, url: p.url, title: p.title } : undefined;
  }

  async createBoard(owner: string, title: string, opts: { linkRepo?: RepoRef } = {}): Promise<BoardRef> {
    const { data: ownerData } = await this.call(() => this.octokit.rest.users.getByUsername({ username: owner }));
    let repositoryId: string | undefined;
    if (opts.linkRepo) {
      const { data } = await this.call(() => this.octokit.rest.repos.get({ owner: opts.linkRepo!.owner, repo: opts.linkRepo!.name }));
      repositoryId = data.node_id;
    }
    const res = await this.call(() =>
      this.octokit.graphql<{ createProjectV2: { projectV2: { id: string; url: string; title: string } } }>(
        `mutation($ownerId: ID!, $title: String!, $repositoryId: ID) {
           createProjectV2(input: { ownerId: $ownerId, title: $title, repositoryId: $repositoryId }) {
             projectV2 { id url title }
           }
         }`,
        { ownerId: ownerData.node_id, title, repositoryId: repositoryId ?? null },
      ),
    );
    const p = res.createProjectV2.projectV2;
    return { id: p.id, url: p.url, title: p.title };
  }

  async postStatus(repo: RepoRef, sha: string, state: CheckState, context: string, description?: string): Promise<void> {
    await this.call(() =>
      this.octokit.rest.repos.createCommitStatus({
        ...gh(repo),
        sha,
        state,
        context,
        ...(description ? { description: description.slice(0, 140) } : {}),
      }),
    );
  }

  /**
   * Commit statuses (what mvpb/checks posts) and check runs (what GitHub Actions reports; the
   * run's name is the job name). Both count; a check run overrides a status of the same name.
   */
  async getStatuses(repo: RepoRef, sha: string): Promise<Record<string, CheckState>> {
    const list = await this.call(() => this.octokit.paginate(this.octokit.rest.repos.listCommitStatusesForRef, { ...gh(repo), ref: sha, per_page: 100 }));
    const out: Record<string, CheckState> = {};
    // newest first: the first entry per context wins
    for (const s of list) if (!(s.context.toLowerCase() in out)) out[s.context.toLowerCase()] = s.state as CheckState;
    const runs = await this.call(() => this.octokit.paginate(this.octokit.rest.checks.listForRef, { ...gh(repo), ref: sha, per_page: 100 }));
    const seen = new Set<string>();
    for (const r of runs) {
      const name = r.name.toLowerCase();
      if (seen.has(name)) continue; // newest first
      seen.add(name);
      out[name] = runState(r.status, r.conclusion);
    }
    return out;
  }

  async failureDetails(repo: RepoRef, sha: string): Promise<string> {
    const runs = await this.call(() => this.octokit.paginate(this.octokit.rest.checks.listForRef, { ...gh(repo), ref: sha, per_page: 100 }));
    const failed = runs.filter((r) => r.status === "completed" && ["failure", "timed_out", "cancelled", "action_required"].includes(String(r.conclusion)));
    const parts: string[] = [];
    for (const r of failed.slice(0, 3)) {
      parts.push(`Failed check: ${r.name} (${r.conclusion})`);
      if (r.output?.title || r.output?.summary) parts.push([r.output.title, r.output.summary].filter(Boolean).join(": ").slice(0, 400));
      try {
        // an Actions job's check run id is the job id; its log is plain text behind a redirect
        const res = await this.octokit.request("GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs", { ...gh(repo), job_id: r.id });
        const text = typeof res.data === "string" ? res.data : Buffer.from(res.data as ArrayBuffer).toString("utf8");
        const lines = text
          .split(/\r?\n/)
          .map((l) => l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, "").replace(/\x1b\[[0-9;]*m/g, ""))
          .filter((l) => l.trim() && !/^##\[(group|endgroup)\]/.test(l));
        // the failure is at the end of the failing step: drop package-manager chatter and keep the last lines around the last error
        const end = lines.findIndex((l) => /^Post job cleanup/.test(l));
        const quiet = (end > 0 ? lines.slice(0, end) : lines).filter((l) => !/^(Get|Hit|Ign|Fetched|Selecting|Preparing|Unpacking|Setting up):?\s?\d*/.test(l));
        const errs = quiet.map((l, i) => (/(error|failed|✘|×|expected|received|timeout|ELIFECYCLE|exit code|E:)/i.test(l) ? i : -1)).filter((i) => i >= 0);
        const last = errs.length ? errs[errs.length - 1]! : quiet.length - 1;
        parts.push(quiet.slice(Math.max(0, last - 30), last + 10).join("\n"));
      } catch {
        parts.push("(the log could not be read)");
      }
    }
    return parts.join("\n").slice(0, 3500);
  }

  private toPr(d: { number: number; html_url: string; state: string; merged?: boolean; merged_at?: string | null; head: { ref: string; sha: string }; base: { ref: string } }): PullRequest {
    const merged = d.merged === true || !!d.merged_at;
    return {
      number: d.number,
      url: d.html_url,
      state: merged ? "merged" : d.state === "open" ? "open" : "closed",
      headBranch: d.head.ref,
      baseBranch: d.base.ref,
      headSha: d.head.sha,
    };
  }

  async createPullRequest(repo: RepoRef, i: { head: string; base: string; title: string; body: string }): Promise<PullRequest> {
    const { data } = await this.call(() => this.octokit.rest.pulls.create({ ...gh(repo), head: i.head, base: i.base, title: i.title, body: i.body }));
    return this.toPr(data);
  }

  async getPullRequest(repo: RepoRef, number: number): Promise<PullRequest | undefined> {
    try {
      const { data } = await this.call(() => this.octokit.rest.pulls.get({ ...gh(repo), pull_number: number }));
      return this.toPr(data);
    } catch (e) {
      if (e instanceof ProviderError && e.code === "not_found") return undefined;
      throw e;
    }
  }

  async findOpenPullRequest(repo: RepoRef, headBranch: string): Promise<PullRequest | undefined> {
    const { data } = await this.call(() =>
      this.octokit.rest.pulls.list({ ...gh(repo), state: "open", head: `${repo.owner}:${headBranch}`, per_page: 5 }),
    );
    const first = data[0];
    return first ? this.toPr(first) : undefined;
  }

  async mergePullRequest(repo: RepoRef, number: number): Promise<void> {
    await this.call(() => this.octokit.rest.pulls.merge({ ...gh(repo), pull_number: number, merge_method: "squash" }));
  }

  async createWorkItem(repo: RepoRef, board: BoardRef | undefined, input: WorkItemInput): Promise<WorkItem> {
    const state = input.state ?? "todo";
    const { data } = await this.call(() =>
      this.octokit.rest.issues.create({
        ...gh(repo),
        title: input.title,
        body: input.body,
        labels: [LABEL.managed, LABEL.kind(input.kind), LABEL.id(input.cliId), LABEL.state(state)],
      }),
    );
    if (input.parent) {
      // native sub-issue link where the API allows it; the body already says "Part of #n"
      await this.call(() =>
        this.octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues", {
          ...gh(repo),
          issue_number: input.parent!.number,
          sub_issue_id: data.id,
        } as never),
      ).catch(() => undefined);
    }
    if (board) await this.putOnBoard(board, data.node_id, state);
    return toWorkItem(data as IssueLike)!;
  }

  async listWorkItems(repo: RepoRef): Promise<WorkItem[]> {
    const issues = await this.call(() =>
      this.octokit.paginate(this.octokit.rest.issues.listForRepo, { ...gh(repo), labels: LABEL.managed, state: "all", per_page: 100 }),
    );
    return issues.map((i) => toWorkItem(i as IssueLike)).filter((x): x is WorkItem => x !== undefined);
  }

  async updateWorkItem(repo: RepoRef, number: number, patch: WorkItemPatch, board?: BoardRef): Promise<void> {
    const { data: cur } = await this.call(() => this.octokit.rest.issues.get({ ...gh(repo), issue_number: number }));
    let labels = labelNames(cur.labels);
    if (patch.state) labels = [...labels.filter((l) => !l.startsWith("mvpb-state:")), LABEL.state(patch.state)];
    if (patch.blocked !== undefined) labels = [...labels.filter((l) => l !== LABEL.blocked), ...(patch.blocked ? [LABEL.blocked] : [])];
    const closing = patch.closed === undefined ? {} : patch.closed === false ? { state: "open" as const } : { state: "closed" as const, state_reason: patch.closed };
    await this.call(() =>
      this.octokit.rest.issues.update({
        ...gh(repo),
        issue_number: number,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.body !== undefined ? { body: patch.body } : {}),
        labels,
        ...closing,
      }),
    );
    if (patch.comment) {
      await this.call(() => this.octokit.rest.issues.createComment({ ...gh(repo), issue_number: number, body: patch.comment! }));
    }
    if (patch.state && board) await this.putOnBoard(board, cur.node_id, patch.state);
  }

  /**
   * Add the issue to the Project (if it is not there) and mirror its state into the Status
   * column. Best effort: labels are the source of truth, so a Project that lacks the column or
   * an option never fails the build.
   */
  private async putOnBoard(board: BoardRef, issueNodeId: string, state: WorkItemState): Promise<void> {
    try {
      let itemId: string | undefined;
      const found = await this.octokit.graphql<{ node: { projectItems: { nodes: { id: string; project: { id: string } }[] } } }>(
        `query($id: ID!) { node(id: $id) { ... on Issue { projectItems(first: 50) { nodes { id project { id } } } } } }`,
        { id: issueNodeId },
      );
      itemId = found.node.projectItems.nodes.find((n) => n.project.id === board.id)?.id;
      if (!itemId) {
        const added = await this.octokit.graphql<{ addProjectV2ItemById: { item: { id: string } } }>(
          `mutation($project: ID!, $content: ID!) { addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } } }`,
          { project: board.id, content: issueNodeId },
        );
        itemId = added.addProjectV2ItemById.item.id;
      }
      const f = await this.octokit.graphql<{ node: { field: { id: string; options: { id: string; name: string }[] } | null } }>(
        `query($project: ID!) { node(id: $project) { ... on ProjectV2 { field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name } } } } } }`,
        { project: board.id },
      );
      const field = f.node.field;
      const option = field?.options.find((o) => STATE_NAMES[state].some((n) => n.toLowerCase() === o.name.toLowerCase()));
      if (!field || !option) return;
      await this.octokit.graphql(
        `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) { updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { projectV2Item { id } } }`,
        { project: board.id, item: itemId, field: field.id, option: option.id },
      );
    } catch {
      // the Project column is a view; the labels on the issue are authoritative
    }
  }
}
