import type { State } from "./schemas.js";

const OUT_OF_SCOPE = new Set(["descoped", "removed", "split"]);

/** Merged points / total points in scope. 100 only once final review has passed. */
export function progressPercent(state: State): number {
  let total = 0;
  let merged = 0;
  for (const s of Object.values(state.stories)) {
    if (OUT_OF_SCOPE.has(s.status)) continue;
    total += s.points;
    if (s.status === "merged") merged += s.points;
  }
  const pct = total === 0 ? 0 : Math.floor((merged / total) * 100);
  if (state.finalReviewPassed) return 100;
  return Math.min(pct, 99);
}
