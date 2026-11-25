import { ProviderError } from "./errors.js";
import type {
  BoardRef,
  CheckState,
  Owner,
  Permission,
  Provider,
  ProtectResult,
  PullRequest,
  Repo,
  WorkItem,
  WorkflowRun,
  WorkItemInput,
  WorkItemPatch,
  RepoRef,
} from "./types.js";

export interface FakeOptions {
  user?: string;
  orgs?: { login: string; canCreate: boolean }[];
  /** Plan limitation: protection is not available on private repos. */
  protectionUnavailableForPrivate?: boolean;
}

/** In-memory provider used in CI and as the reference for the contract tests. */
export class FakeProvider implements Provider {
  readonly kind = "fake";
  private repos = new Map<string, Repo>();
  private statuses = new Map<string, { context: string; state: CheckState }[]>();
  private boards: BoardRef[] = [];
  private branches = new Map<string, string>();
  private prs = new Map<string, PullRequest[]>();
  readonly protectedRepos = new Map<string, string[]>();
  private readonly user: string;
  private readonly orgs: { login: string; canCreate: boolean }[];
  private readonly noPrivateProtection: boolean;

  constructor(o: FakeOptions = {}) {
    this.user = o.user ?? "alice";
    this.orgs = o.orgs ?? [
      { login: "acme", canCreate: true },
      { login: "locked", canCreate: false },
    ];
    this.noPrivateProtection = o.protectionUnavailableForPrivate ?? false;
  }

  async currentUser(): Promise<Owner> {
    return { login: this.user, type: "user" };
  }

  async listOwners(): Promise<Owner[]> {
    return [{ login: this.user, type: "user" }, ...this.orgs.map((o) => ({ login: o.login, type: "org" as const }))];
  }

  private permission(owner: string): Permission {
    if (owner === this.user) return { ok: true };
    const org = this.orgs.find((o) => o.login === owner);
    if (!org) return { ok: false, reason: `Not a member of ${owner}` };
    return org.canCreate ? { ok: true } : { ok: false, reason: `Members of ${owner} cannot create repositories` };
  }

  async canCreateRepo(owner: string) {
    return this.permission(owner);
  }

  async createRepo(owner: string, name: string, opts: { private?: boolean } = {}): Promise<Repo> {
    const p = this.permission(owner);
    if (!p.ok) throw new ProviderError("forbidden", p.reason ?? "forbidden");
    const key = `${owner}/${name}`;
    if (this.repos.has(key)) throw new ProviderError("conflict", `${key} already exists`);
    const repo: Repo = {
      owner,
      name,
      url: `https://fake.test/${key}`,
      cloneUrl: `https://fake.test/${key}.git`,
      defaultBranch: "main",
      private: opts.private ?? true,
      empty: true,
    };
    this.repos.set(key, repo);
    return structuredClone(repo);
  }

  async getRepo(owner: string, name: string) {
    const r = this.repos.get(`${owner}/${name}`);
    return r ? structuredClone(r) : undefined;
  }

  /** Test helper: simulate the first push. */
  markPushed(repo: RepoRef) {
    const r = this.repos.get(`${repo.owner}/${repo.name}`);
    if (r) r.empty = false;
  }

  async protectMain(repo: RepoRef, opts: { requiredChecks?: string[] } = {}): Promise<ProtectResult> {
    const r = this.repos.get(`${repo.owner}/${repo.name}`);
    if (!r) throw new ProviderError("not_found", "repo not found");
    if (r.private && this.noPrivateProtection) {
      return { protected: false, method: "none", reason: "Branch protection needs a paid plan for private repositories" };
    }
    this.protectedRepos.set(`${repo.owner}/${repo.name}`, opts.requiredChecks ?? []);
    return { protected: true, method: "ruleset" };
  }

  readonly variables = new Map<string, Map<string, string>>();
  readonly environments = new Map<string, Set<string>>();
  readonly dispatched: { repo: string; file: string; ref: string }[] = [];
  /** Test helper: what the next workflow run looks like. */
  workflowRun: WorkflowRun | undefined;

  private vars(repo: RepoRef) {
    const k = `${repo.owner}/${repo.name}`;
    if (!this.repos.has(k)) throw new ProviderError("not_found", "repo not found");
    if (!this.variables.has(k)) this.variables.set(k, new Map());
    return this.variables.get(k)!;
  }
  async setRepoVariable(repo: RepoRef, name: string, value: string) {
    this.vars(repo).set(name, value);
  }
  async deleteRepoVariable(repo: RepoRef, name: string) {
    this.vars(repo).delete(name);
  }
  async ensureEnvironment(repo: RepoRef, name: string) {
    this.vars(repo);
    const k = `${repo.owner}/${repo.name}`;
    this.environments.set(k, (this.environments.get(k) ?? new Set()).add(name));
  }
  async deleteEnvironment(repo: RepoRef, name: string) {
    this.environments.get(`${repo.owner}/${repo.name}`)?.delete(name);
  }
  async dispatchWorkflow(repo: RepoRef, file: string, ref: string) {
    this.vars(repo);
    this.dispatched.push({ repo: `${repo.owner}/${repo.name}`, file, ref });
  }
  async latestWorkflowRun(repo: RepoRef) {
    this.vars(repo);
    return this.workflowRun ? structuredClone(this.workflowRun) : undefined;
  }
  async repoIds(repo: RepoRef) {
    this.vars(repo);
    return { repoId: 1000 + repo.name.length, ownerId: 2000 + repo.owner.length };
  }

  private items = new Map<string, WorkItem[]>();
  /** Test helper: what the board shows, including comments and parent links. */
  readonly comments = new Map<string, string[]>();
  readonly parents = new Map<string, number>();
  readonly onBoard = new Map<string, number[]>();

  private itemList(repo: RepoRef): WorkItem[] {
    const k = `${repo.owner}/${repo.name}`;
    if (!this.repos.has(k)) throw new ProviderError("not_found", "repo not found");
    if (!this.items.has(k)) this.items.set(k, []);
    return this.items.get(k)!;
  }

  async createWorkItem(repo: RepoRef, board: BoardRef | undefined, input: WorkItemInput): Promise<WorkItem> {
    const list = this.itemList(repo);
    const number = list.length + 1;
    const item: WorkItem = {
      number,
      url: `https://fake.test/${repo.owner}/${repo.name}/issues/${number}`,
      kind: input.kind,
      cliId: input.cliId,
      title: input.title,
      body: input.body,
      state: input.state ?? "todo",
      closed: false,
      blocked: false,
    };
    list.push(item);
    if (input.parent) this.parents.set(`${repo.owner}/${repo.name}#${number}`, input.parent.number);
    if (board) this.onBoard.set(board.id, [...(this.onBoard.get(board.id) ?? []), number]);
    return structuredClone(item);
  }

  async listWorkItems(repo: RepoRef): Promise<WorkItem[]> {
    return structuredClone(this.itemList(repo));
  }

  async updateWorkItem(repo: RepoRef, number: number, patch: WorkItemPatch, board?: BoardRef): Promise<void> {
    void board;
    const item = this.itemList(repo).find((i) => i.number === number);
    if (!item) throw new ProviderError("not_found", `item ${number} not found`);
    if (patch.title !== undefined) item.title = patch.title;
    if (patch.body !== undefined) item.body = patch.body;
    if (patch.state !== undefined) item.state = patch.state;
    if (patch.blocked !== undefined) item.blocked = patch.blocked;
    if (patch.closed !== undefined) item.closed = patch.closed !== false;
    if (patch.comment) {
      const k = `${repo.owner}/${repo.name}#${number}`;
      this.comments.set(k, [...(this.comments.get(k) ?? []), patch.comment]);
    }
  }

  /** Test helper: a branch now exists on the remote at a new commit. */
  pushBranch(repo: RepoRef, branch: string): string {
    const sha = `sha-${branch}-${this.branches.size + 1}`;
    this.branches.set(`${repo.owner}/${repo.name}#${branch}`, sha);
    return sha;
  }

  private list(repo: RepoRef): PullRequest[] {
    const k = `${repo.owner}/${repo.name}`;
    if (!this.repos.has(k)) throw new ProviderError("not_found", "repo not found");
    if (!this.prs.has(k)) this.prs.set(k, []);
    return this.prs.get(k)!;
  }

  async createPullRequest(repo: RepoRef, i: { head: string; base: string; title: string; body: string }): Promise<PullRequest> {
    const list = this.list(repo);
    const sha = this.branches.get(`${repo.owner}/${repo.name}#${i.head}`);
    if (!sha) throw new ProviderError("conflict", `branch ${i.head} does not exist on the remote`);
    if (list.some((p) => p.state === "open" && p.headBranch === i.head)) {
      throw new ProviderError("conflict", "A pull request already exists for this branch");
    }
    const n = list.length + 1;
    const pr: PullRequest = {
      number: n,
      url: `https://fake.test/${repo.owner}/${repo.name}/pull/${n}`,
      state: "open",
      headBranch: i.head,
      baseBranch: i.base,
      headSha: sha,
    };
    list.push(pr);
    return structuredClone(pr);
  }

  async getPullRequest(repo: RepoRef, number: number) {
    const p = this.list(repo).find((x) => x.number === number);
    return p ? structuredClone(p) : undefined;
  }

  async findOpenPullRequest(repo: RepoRef, head: string) {
    const p = this.list(repo).find((x) => x.state === "open" && x.headBranch === head);
    return p ? structuredClone(p) : undefined;
  }

  private mergeFailures: string[] = [];
  /** Test helper: the next merge is refused with this message (for example a conflict). */
  failNextMerge(message: string): void {
    this.mergeFailures.push(message);
  }

  async mergePullRequest(repo: RepoRef, number: number): Promise<void> {
    const failure = this.mergeFailures.shift();
    if (failure) throw new ProviderError("conflict", failure);
    const p = this.list(repo).find((x) => x.number === number);
    if (!p) throw new ProviderError("not_found", "pull request not found");
    if (p.state !== "open") throw new ProviderError("conflict", `pull request is ${p.state}`);
    const required = this.protectedRepos.get(`${repo.owner}/${repo.name}`) ?? [];
    const have = await this.getStatuses(repo, p.headSha);
    const missing = required.filter((c) => have[c.toLowerCase()] !== "success");
    if (missing.length) {
      throw new ProviderError("conflict", `Required status checks are not passing: ${missing.join(", ")}`);
    }
    p.state = "merged";
  }

  async updateRequiredChecks(repo: RepoRef, checks: string[]): Promise<ProtectResult> {
    const k = `${repo.owner}/${repo.name}`;
    if (!this.protectedRepos.has(k)) {
      return { protected: false, method: "none", reason: "main is not protected, so there is no rule to update" };
    }
    this.protectedRepos.set(k, checks);
    return { protected: true, method: "ruleset" };
  }

  async canCreateBoard(owner: string) {
    return this.permission(owner).ok || this.orgs.some((o) => o.login === owner)
      ? { ok: true }
      : { ok: false, reason: `Not a member of ${owner}` };
  }

  private boardOf = new Map<string, BoardRef>();

  async findBoard(repo: RepoRef): Promise<BoardRef | undefined> {
    return this.boardOf.get(`${repo.owner}/${repo.name}`);
  }

  async createBoard(owner: string, title: string, opts: { linkRepo?: RepoRef } = {}): Promise<BoardRef> {
    const p = await this.canCreateBoard(owner);
    if (!p.ok) throw new ProviderError("forbidden", p.reason ?? "forbidden");
    const b = { id: `board-${this.boards.length + 1}`, url: `https://fake.test/${owner}/projects/${this.boards.length + 1}`, title };
    this.boards.push(b);
    if (opts.linkRepo) this.boardOf.set(`${opts.linkRepo.owner}/${opts.linkRepo.name}`, b);
    return b;
  }

  async postStatus(repo: RepoRef, sha: string, state: CheckState, context: string) {
    if (!this.repos.has(`${repo.owner}/${repo.name}`)) throw new ProviderError("not_found", "repo not found");
    const k = `${repo.owner}/${repo.name}@${sha}`;
    this.statuses.set(k, [{ context, state }, ...(this.statuses.get(k) ?? [])]);
  }

  async getStatuses(repo: RepoRef, sha: string) {
    const out: Record<string, CheckState> = {};
    for (const s of this.statuses.get(`${repo.owner}/${repo.name}@${sha}`) ?? []) {
      if (!(s.context.toLowerCase() in out)) out[s.context.toLowerCase()] = s.state;
    }
    return out;
  }
}
