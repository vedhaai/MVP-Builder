import { z } from "zod";
import { PlannedStory, type Story } from "./schemas.js";
import type { ProductSpec } from "./spec.js";

export const StoriesFile = z.object({ stories: z.array(PlannedStory).min(1) });

export const repoRolesFor = (layout: string): string[] => (layout === "separate" ? ["web", "api", "spec"] : ["main"]);

/**
 * Checks the story planner's first-plan output (temporary keys). The CLI assigns the real IDs
 * on import; nothing here may use S-001 style IDs.
 */
export function parseStories(text: string, spec: ProductSpec, layout: string): { planned?: PlannedStory[]; errors: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { errors: ["stories.json is not valid JSON"] };
  }
  const r = StoriesFile.safeParse(raw);
  if (!r.success) return { errors: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
  const stories = r.data.stories;
  const errors: string[] = [];
  const byKey = new Map<string, PlannedStory>();
  const reqIds = new Set(spec.requirements.map((q) => q.id));
  const roles = repoRolesFor(layout);

  for (const s of stories) {
    if (/^S-\d+$/.test(s.key)) errors.push(`story key "${s.key}" looks like a CLI ID; use a temporary key such as w0-scaffold`);
    if (byKey.has(s.key)) errors.push(`duplicate story key ${s.key}`);
    byKey.set(s.key, s);
  }
  for (const s of stories) {
    if (s.points < 1 || s.points > 13) errors.push(`${s.key}: points must be 1 to 13 (split bigger stories)`);
    if (s.acceptance.length === 0) errors.push(`${s.key}: needs at least one acceptance criterion (they become the story's tasks)`);
    if (s.repos.length === 0) errors.push(`${s.key}: needs at least one repo (${roles.join(", ")})`);
    for (const repo of s.repos) if (!roles.includes(repo)) errors.push(`${s.key}: repo "${repo}" is not valid for the ${layout} layout (use ${roles.join(", ")})`);
    for (const q of s.requirements) if (!reqIds.has(q)) errors.push(`${s.key}: cites unknown requirement ${q}`);
    for (const d of s.dependsOn) {
      const dep = byKey.get(d);
      if (!dep) errors.push(`${s.key}: depends on unknown story ${d}`);
      else if (d === s.key) errors.push(`${s.key}: depends on itself`);
      else if (dep.wave > s.wave) errors.push(`${s.key}: depends on ${d} from a later wave`);
    }
  }
  if (!stories.some((s) => s.wave === 0)) errors.push("there is no wave 0 story: wave 0 is always the scaffold, schema, auth, API contract, design tokens and CI");
  const covered = new Set(stories.flatMap((s) => s.requirements));
  for (const q of reqIds) if (!covered.has(q)) errors.push(`requirement ${q} is not covered by any story`);
  return errors.length ? { errors } : { planned: stories, errors: [] };
}

export interface FindingLike {
  severity: string;
  requirementId?: string | undefined;
  storyId?: string | undefined;
  message: string;
}

/**
 * A failed review or final test sends work back as linked work items: one fix story per blocker or
 * major finding. The repo comes from the story the finding names, else from the story most recently
 * merged, else the first repo of the layout.
 */
export function fixStoriesFromFindings(
  findings: FindingLike[],
  stories: Record<string, Story>,
  opts: { wave: number; label: string; layout: string },
): PlannedStory[] {
  const fallback = repoRolesFor(opts.layout).slice(0, 1);
  return findings
    .filter((f) => f.severity !== "minor")
    .map((f, i) => {
      const about = f.storyId ? stories[f.storyId] : undefined;
      return {
        key: `fix-${i + 1}`,
        title: `Fix: ${f.message.replace(/\s+/g, " ").slice(0, 70)}`,
        acceptance: [f.message, ...(f.storyId ? [`Raised against ${f.storyId} (${opts.label})`] : [`Raised in ${opts.label}`])],
        dependsOn: [],
        repos: about?.repos.length ? about.repos : fallback,
        points: 2,
        wave: opts.wave,
        requirements: f.requirementId ? [f.requirementId] : [],
      };
    });
}
