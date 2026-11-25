import { ReplanOp, Story, type PlannedStory, type State } from "./schemas.js";

export class ReplanError extends Error {}
export class ScopeApprovalRequired extends ReplanError {}

const pad = (n: number) => String(n).padStart(3, "0");

/** Assign CLI story IDs to planned stories. Planner keys are discarded afterwards. */
function assignIds(state: State, planned: PlannedStory[], extra: Partial<Story> = {}): string[] {
  const keyToId = new Map<string, string>();
  for (const p of planned) {
    if (keyToId.has(p.key)) throw new ReplanError(`Duplicate planner key ${p.key}`);
    keyToId.set(p.key, `S-${pad(state.nextStoryNumber++)}`);
  }
  const resolve = (ref: string) => {
    const id = keyToId.get(ref) ?? (state.stories[ref] ? ref : undefined);
    if (!id) throw new ReplanError(`Unknown dependency ${ref}`);
    return id;
  };
  for (const p of planned) {
    const id = keyToId.get(p.key)!;
    state.stories[id] = Story.parse({
      id,
      title: p.title,
      acceptance: p.acceptance,
      dependsOn: p.dependsOn.map(resolve),
      repos: p.repos,
      points: p.points,
      wave: p.wave,
      requirements: p.requirements,
      ...extra,
    });
  }
  return [...keyToId.values()];
}

/** First plan: temporary keys in, CLI IDs out. */
export function importPlan(state: State, planned: PlannedStory[]): State {
  if (Object.keys(state.stories).length > 0) {
    throw new ReplanError("Plan already imported; use a replan diff");
  }
  const next = structuredClone(state);
  assignIds(next, planned);
  assertAcyclic(next);
  return next;
}

/**
 * Append stories to an existing plan (fix stories from a failed review, bug stories from final
 * testing, the final end-to-end test story). Temporary keys in, CLI IDs out; dependencies may
 * name existing IDs. Unlike a replan this changes no requirements, so it needs no approval.
 */
export function addStories(state: State, planned: PlannedStory[], extra: Partial<Story> = {}): { state: State; ids: string[] } {
  const next = structuredClone(state);
  const ids = assignIds(next, planned, extra);
  assertAcyclic(next);
  return { state: next, ids };
}

export function requiresScopeApproval(ops: ReplanOp[]): boolean {
  return ops.some(
    (o) =>
      o.op === "add" ||
      o.op === "remove" ||
      (o.op === "modify" && o.changes.requirements !== undefined),
  );
}

/** A replan is a diff against existing IDs. Items are never deleted; merged stories are immutable. */
export function applyReplan(
  state: State,
  rawOps: unknown[],
  opts: { scopeApproved?: boolean } = {},
): State {
  const ops = rawOps.map((o) => ReplanOp.parse(o));
  if (requiresScopeApproval(ops) && !opts.scopeApproved) {
    throw new ScopeApprovalRequired("Replan changes scope; user approval required");
  }
  const next = structuredClone(state);
  const live = (id: string): Story => {
    const s = next.stories[id];
    if (!s) throw new ReplanError(`Unknown story ${id}`);
    if (s.status === "merged") {
      throw new ReplanError(`${id} is merged and immutable; add a new story instead`);
    }
    if (s.status === "removed" || s.status === "split" || s.status === "descoped") {
      throw new ReplanError(`${id} is already ${s.status}`);
    }
    return s;
  };
  for (const op of ops) {
    switch (op.op) {
      case "keep":
        if (!next.stories[op.id]) throw new ReplanError(`Unknown story ${op.id}`);
        break;
      case "modify": {
        const s = live(op.id);
        Object.assign(s, op.changes);
        break;
      }
      case "add":
        assignIds(next, [op.story]);
        break;
      case "remove": {
        const s = live(op.id);
        s.status = "removed";
        s.note = op.reason;
        break;
      }
      case "split": {
        const orig = live(op.id);
        const newIds = assignIds(next, op.into, { splitFrom: op.id });
        orig.status = "split";
        orig.replacedBy = newIds;
        // dependents of the original now depend on every replacement
        for (const s of Object.values(next.stories)) {
          if (s.dependsOn.includes(op.id)) {
            s.dependsOn = [...s.dependsOn.filter((d) => d !== op.id), ...newIds];
          }
        }
        break;
      }
    }
  }
  assertAcyclic(next);
  return next;
}

function assertAcyclic(state: State): void {
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string): void => {
    if (done.has(id)) return;
    if (visiting.has(id)) throw new ReplanError(`Dependency cycle at ${id}`);
    visiting.add(id);
    for (const d of state.stories[id]?.dependsOn ?? []) visit(d);
    visiting.delete(id);
    done.add(id);
  };
  Object.keys(state.stories).forEach(visit);
}
