import type { RepoRef } from "@mvpb/providers-core";

/** https://github.com/owner/name(.git) -> { owner, name }. Anything else is not a GitHub remote. */
export function parseGitHubRemote(url: string): RepoRef | undefined {
  const m = url.trim().match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  return m ? { owner: m[1]!, name: m[2]! } : undefined;
}
