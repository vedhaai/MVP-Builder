export interface Owner {
  login: string;
  type: "user" | "org";
}

export interface RepoRef {
  owner: string;
  name: string;
}

export interface Repo extends RepoRef {
  url: string;
  /** Never contains credentials. */
  cloneUrl: string;
  defaultBranch: string;
  private: boolean;
  /** True until the first commit is pushed. */
  empty: boolean;
}

export interface BoardRef {
  id: string;
  url: string;
  title: string;
}

export type CheckState = "pending" | "success" | "failure" | "error";

export interface Permission {
  ok: boolean;
  reason?: string;
}

export interface ProtectResult {
  protected: boolean;
  method: "ruleset" | "branch-protection" | "none";
  /** Why protection could not be applied (for example a plan limitation). */
  reason?: string;
}

export interface RepoHost {
  readonly kind: string;
  currentUser(): Promise<Owner>;
  /** The signed-in user plus every organization they belong to. */
  listOwners(): Promise<Owner[]>;
  /** Checked before the user is offered a choice, so only what will work is offered. */
  canCreateRepo(owner: string): Promise<Permission>;
  /** Creates an empty repo (no initial commit). */
  createRepo(
    owner: string,
    name: string,
    opts?: { private?: boolean; description?: string },
  ): Promise<Repo>;
  getRepo(owner: string, name: string): Promise<Repo | undefined>;
  /** Call after the default branch exists. Reports honestly when the plan does not allow it. */
  protectMain(repo: RepoRef, opts?: { requiredChecks?: string[] }): Promise<ProtectResult>;
  /** Change which status checks main requires (switching between CI and the CLI-posted status). */
  updateRequiredChecks(repo: RepoRef, checks: string[]): Promise<ProtectResult>;
}

export interface Board {
  canCreateBoard(owner: string): Promise<Permission>;
  createBoard(owner: string, title: string, opts?: { linkRepo?: RepoRef }): Promise<BoardRef>;
  /** The board linked to a repo, so a lost workspace record can be rebuilt. */
  findBoard(repo: RepoRef): Promise<BoardRef | undefined>;
}

export interface CiStatus {
  postStatus(
    repo: RepoRef,
    sha: string,
    state: CheckState,
    context: string,
    description?: string,
  ): Promise<void>;
  /** Latest state per context for a commit. */
  getStatuses(repo: RepoRef, sha: string): Promise<Record<string, CheckState>>;
  /**
   * Why the checks on this commit failed, as short text (failed job, step and the end of its log), so an
   * agent that cannot reach the provider can fix it. Optional: a provider without it gives no details.
   */
  failureDetails?(repo: RepoRef, sha: string): Promise<string>;
}

export interface PullRequest {
  number: number;
  url: string;
  state: "open" | "merged" | "closed";
  headBranch: string;
  baseBranch: string;
  /** Commit the PR head points at; checks are read from this SHA. */
  headSha: string;
}

export interface PullRequests {
  createPullRequest(
    repo: RepoRef,
    input: { head: string; base: string; title: string; body: string },
  ): Promise<PullRequest>;
  getPullRequest(repo: RepoRef, number: number): Promise<PullRequest | undefined>;
  /** The open PR from this head branch, if any, so a retry never opens a second one. */
  findOpenPullRequest(repo: RepoRef, headBranch: string): Promise<PullRequest | undefined>;
  /** Squash-merges. Fails with code "conflict" when required checks are not green or it is not open. */
  mergePullRequest(repo: RepoRef, number: number): Promise<void>;
}

export type WorkItemKind = "epic" | "feature" | "story";
export type WorkItemState = "todo" | "in_progress" | "in_review" | "done";

export interface WorkItemInput {
  kind: WorkItemKind;
  /** CLI-assigned ID (E1, F2, S-003). Providers store it so state can be rebuilt from the board. */
  cliId: string;
  title: string;
  /** Markdown. The caller embeds the machine-readable marker; providers return it unchanged. */
  body: string;
  /** Epic for a feature, feature for a story. Linked natively where the provider can. */
  parent?: { number: number };
  state?: WorkItemState;
}

export interface WorkItem {
  number: number;
  url: string;
  kind: WorkItemKind;
  cliId: string;
  title: string;
  body: string;
  state: WorkItemState;
  /** Closed items are kept, never deleted. */
  closed: boolean;
  blocked: boolean;
}

export interface WorkItemPatch {
  title?: string;
  body?: string;
  state?: WorkItemState;
  blocked?: boolean;
  /** Close with a reason, or reopen with false. */
  closed?: false | "completed" | "not_planned";
  comment?: string;
}

export interface WorkItems {
  /** Creates the item and puts it on the board (when given), linked to its parent. */
  createWorkItem(repo: RepoRef, board: BoardRef | undefined, input: WorkItemInput): Promise<WorkItem>;
  /** Every MVP Builder item in the repo, open and closed. */
  listWorkItems(repo: RepoRef): Promise<WorkItem[]>;
  /** Pass the board so the item moves on it too (best effort; labels stay the source of truth). */
  updateWorkItem(repo: RepoRef, number: number, patch: WorkItemPatch, board?: BoardRef): Promise<void>;
}

export interface WorkflowRun {
  id: number;
  status: "queued" | "in_progress" | "completed";
  conclusion: "success" | "failure" | "cancelled" | null;
  url: string;
}

/** Repository automation: variables (never secrets), environments and workflow runs. */
export interface Automation {
  setRepoVariable(repo: RepoRef, name: string, value: string): Promise<void>;
  deleteRepoVariable(repo: RepoRef, name: string): Promise<void>;
  ensureEnvironment(repo: RepoRef, name: string): Promise<void>;
  deleteEnvironment(repo: RepoRef, name: string): Promise<void>;
  dispatchWorkflow(repo: RepoRef, file: string, ref: string): Promise<void>;
  latestWorkflowRun(repo: RepoRef, file: string): Promise<WorkflowRun | undefined>;
  /** Numeric IDs GitHub may put in OIDC subject claims (the immutable format). */
  repoIds(repo: RepoRef): Promise<{ repoId: number; ownerId: number }>;
}

export interface Provider extends RepoHost, Board, CiStatus, PullRequests, WorkItems, Automation {}

/** Where tokens live. The OS keychain in the CLI; a memory fake in tests. */
export interface TokenStore {
  get(account: string): Promise<string | undefined>;
  set(account: string, token: string): Promise<void>;
  delete(account: string): Promise<void>;
}

export class MemoryTokenStore implements TokenStore {
  private m = new Map<string, string>();
  async get(account: string) {
    return this.m.get(account);
  }
  async set(account: string, token: string) {
    this.m.set(account, token);
  }
  async delete(account: string) {
    this.m.delete(account);
  }
}
