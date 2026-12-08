import type { State } from "./schemas.js";

export const SATISFIED = new Set(["merged", "descoped", "removed", "split"]);
export const SETTLED = SATISFIED;

export function blockedClosure(state: State): Set<string> {
  // every story that is blocked, or depends (transitively) on a blocked one
  const stories = Object.values(state.stories);
  const bad = new Set(stories.filter((s) => s.status === "blocked").map((s) => s.id));
  let changed = true;
  while (changed) {
    changed = false;
    for (const s of stories) {
      if (bad.has(s.id) || SETTLED.has(s.status)) continue;
      if (s.dependsOn.some((d) => bad.has(d))) {
        bad.add(s.id);
        changed = true;
      }
    }
  }
  return bad;
}
