import type { State, Story, StepName } from "./schemas.js";
import type { Role } from "./steps.js";

export const MAX_ATTEMPTS = 5;

export interface Measurement {
  /** false is a failed attempt (counts toward the 3). */
  passed: boolean;
  detail?: string;
  /**
   * What a pass means: "merged" (default), "in_review" (PR open, waiting for the provider's
   * check), or "waiting" (nothing failed, but the CLI cannot proceed yet; no attempt is spent).
   */
  status?: "merged" | "in_review" | "waiting";
  /** Story fields the CLI learned (PR numbers, baseline, integrity decisions). */
  updates?: Partial<Story>;
}

/** Everything the engine needs from the outside world. Fakes implement it in tests. */
export interface Ports {
  fileExists(workspaceRelativePath: string): boolean;
  /** Workspace-relative text file, or undefined if missing. */
  readFile?(workspaceRelativePath: string): string | undefined;
  /** Stable hash over the given files' paths and contents. */
  hashFiles?(workspaceRelativePaths: string[], base: string): string;
  /** Files under a workspace-relative directory (relative paths, recursive), or [] if missing. */
  listFiles?(workspaceRelativeDir: string): string[];
  /** Keep a superseded file (for example a failed review) under a new name. */
  moveFile?(from: string, to: string): void;
  /** CLI-run checks for a story. The agent's own claims are never used. */
  measure?(story: Story): Promise<Measurement>;
  /** Provider and git lookups used by verify. */
  itemState?(externalId: string): Promise<string | undefined>;
  branchHead?(repo: string, branch: string): Promise<string | undefined>;
  /** Unexpected changes in the workspace (hand edits, wrong branch). Reported by verify. */
  workspaceIssues?(state: State): Promise<string[]>;
}

export type NextResult =
  | {
      kind: "step";
      step: StepName;
      role: Role;
      description: string;
      outputs: string[];
      storyId?: string;
      wave?: number;
      /** The story is built and checked; it waits for the provider's check and the merge. */
      awaitingMerge?: boolean;
      /** Concrete help for this step (where to start, which command to run). */
      hint?: string;
    }
  | { kind: "paused"; reason: string }
  | { kind: "complete" };

export type DoneResult =
  | { ok: true; next: StepName | "complete"; note?: string }
  | { ok: false; reason: string; missing?: string[] };
