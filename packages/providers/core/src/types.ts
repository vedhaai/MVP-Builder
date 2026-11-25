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
}

export interface Board {
  canCreateBoard(owner: string): Promise<Permission>;
  createBoard(owner: string, title: string, opts?: { linkRepo?: RepoRef }): Promise<BoardRef>;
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

export interface Provider extends RepoHost, Board, CiStatus, PullRequests {}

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
