export type Layout = "monorepo" | "separate";
export type RepoRole = "main" | "spec" | "web" | "api";

export interface RenderedFile {
  /** Path relative to the repo root, forward slashes. */
  path: string;
  content: string;
}

export type RenderedRepos = Partial<Record<RepoRole, RenderedFile[]>>;

// There are no stack templates: a new repo starts with a README and .gitignore, and the agent's first
// story scaffolds the project in the chosen technology (docs/DECISIONS.md, 2026-12-01).
export * from "./bootstrap.js";
export * from "./guide.js";
