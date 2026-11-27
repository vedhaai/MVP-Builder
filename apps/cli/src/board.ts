import { closeSync, mkdirSync, openSync, statSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { ActionLog, actionKey, type Engine, type Plan, type ProductSpec, type Story } from "@mvpb/core";
import type { BoardRef, Provider, RepoRef, WorkItem, WorkItemKind, WorkItemPatch, WorkItemState } from "@mvpb/providers-core";

export interface BoardSyncResult {
  created: string[];
  updated: string[];
  closed: string[];
  unchanged: number;
  /** Items on the board that the plan no longer lists. Never deleted. */
  orphans: string[];
  /** CLI IDs that appear more than once on the board (a bug or a manual copy). */
  duplicates: string[];
}

interface Desired {
  kind: WorkItemKind;
  cliId: string;
  title: string;
  parent?: string;
  /** Rendered once the parent's issue number is known. */
  body: (n: (cliId: string) => number | undefined) => string;
  state: WorkItemState;
  blocked: boolean;
  closed: false | "completed" | "not_planned";
  /** Comment to add the moment the item is closed. */
  closeComment?: (n: (cliId: string) => number | undefined) => string;
}

const FOUNDATION_EPIC = "E0";
const FOUNDATION_FEATURE = "F0";

const meta = (m: Record<string, unknown>) => `<!-- mvpb-meta ${JSON.stringify(m)} -->`;
const marker = (id: string) => `<!-- mvpb:${id} -->`;
const ref = (id: string, n: (cliId: string) => number | undefined) => {
  const num = n(id);
  return num ? `${id} (#${num})` : id;
};

/** The feature a story belongs to: the first feature that covers one of its requirements, else Foundation. */
export function featureFor(story: Story, plan: Plan): string {
  for (const q of story.requirements) {
    const f = plan.features.find((x) => x.requirementIds.includes(q));
    if (f) return f.id;
  }
  return FOUNDATION_FEATURE;
}

const AGGREGATE_DONE = new Set(["merged", "descoped", "removed", "split"]);

function aggregate(stories: Story[]): { state: WorkItemState; closed: false | "completed" } {
  const live = stories.filter((s) => !["removed", "split"].includes(s.status));
  if (live.length > 0 && live.every((s) => AGGREGATE_DONE.has(s.status))) return { state: "done", closed: "completed" };
  if (live.some((s) => s.status !== "todo")) return { state: "in_progress", closed: false };
  return { state: "todo", closed: false };
}

function storyView(s: Story): Pick<Desired, "state" | "blocked" | "closed" | "closeComment"> {
  switch (s.status) {
    case "merged":
      return { state: "done", blocked: false, closed: "completed" };
    case "in_progress":
      return { state: "in_progress", blocked: false, closed: false };
    case "in_review":
      return { state: "in_review", blocked: false, closed: false };
    case "blocked":
      return { state: "in_progress", blocked: true, closed: false };
    case "descoped":
      return { state: "todo", blocked: false, closed: "not_planned", closeComment: () => "Descoped by the user." };
    case "removed":
      return { state: "todo", blocked: false, closed: "not_planned", closeComment: () => `Removed from scope${s.note ? `: ${s.note}` : "."}` };
    case "split":
      return {
        state: "todo",
        blocked: false,
        closed: "not_planned",
        closeComment: (n) => `Split into ${s.replacedBy.map((id) => ref(id, n)).join(", ")}.`,
      };
    default:
      return { state: "todo", blocked: false, closed: false };
  }
}

export function buildDesired(spec: ProductSpec, plan: Plan, stories: Record<string, Story>): Desired[] {
  const out: Desired[] = [];
  const list = Object.values(stories).sort((a, b) => a.id.localeCompare(b.id));
  const featureOf = new Map(list.map((s) => [s.id, featureFor(s, plan)]));
  const storiesOfFeature = (fid: string) => list.filter((s) => featureOf.get(s.id) === fid);
  const needsFoundation = storiesOfFeature(FOUNDATION_FEATURE).length > 0;
  const req = new Map(spec.requirements.map((r) => [r.id, r]));

  if (needsFoundation) {
    const agg = aggregate(storiesOfFeature(FOUNDATION_FEATURE));
    out.push({
      kind: "epic", cliId: FOUNDATION_EPIC, title: "E0: Foundation", ...agg, blocked: false,
      body: () => [marker(FOUNDATION_EPIC), meta({ id: FOUNDATION_EPIC, kind: "epic" }), "", "Scaffold, schema, auth, API contract, design tokens and CI. Wave 0."].join("\n"),
    });
  }
  const epicState = new Map<string, ReturnType<typeof aggregate>>();
  for (const e of plan.epics) {
    const agg = aggregate(e.featureIds.flatMap((fid) => storiesOfFeature(fid)));
    epicState.set(e.id, agg);
    out.push({
      kind: "epic", cliId: e.id, title: `${e.id}: ${e.title}`, ...agg, blocked: false,
      body: () => [marker(e.id), meta({ id: e.id, kind: "epic" }), "", `Features: ${e.featureIds.join(", ")}`].join("\n"),
    });
  }
  if (needsFoundation) {
    out.push({
      kind: "feature", cliId: FOUNDATION_FEATURE, title: "F0: Foundation", parent: FOUNDATION_EPIC,
      ...aggregate(storiesOfFeature(FOUNDATION_FEATURE)), blocked: false,
      body: (n) => [marker(FOUNDATION_FEATURE), meta({ id: FOUNDATION_FEATURE, kind: "feature", parent: FOUNDATION_EPIC }), "", `Part of ${ref(FOUNDATION_EPIC, n)}`].join("\n"),
    });
  }
  for (const f of plan.features) {
    const epic = plan.epics.find((e) => e.featureIds.includes(f.id))!;
    out.push({
      kind: "feature", cliId: f.id, title: `${f.id}: ${f.title}`, parent: epic.id,
      ...aggregate(storiesOfFeature(f.id)), blocked: false,
      body: (n) => [
        marker(f.id), meta({ id: f.id, kind: "feature", parent: epic.id }), "",
        `Part of ${ref(epic.id, n)}`, "", f.description, "", "Requirements:",
        ...f.requirementIds.map((q) => `- ${q} (${req.get(q)?.priority}): ${req.get(q)?.text}`),
      ].join("\n"),
    });
  }
  for (const s of list) {
    const parent = featureOf.get(s.id)!;
    out.push({
      kind: "story", cliId: s.id, title: `${s.id}: ${s.title}`, parent,
      body: (n) => [
        marker(s.id),
        meta({ id: s.id, kind: "story", parent, wave: s.wave, points: s.points, dependsOn: s.dependsOn, repos: s.repos, requirements: s.requirements, ...(s.splitFrom ? { splitFrom: s.splitFrom } : {}) }),
        "", `Part of ${ref(parent, n)}`, "",
        "Tasks (acceptance criteria):", ...s.acceptance.map((a) => `- [ ] ${a}`), "",
        `Requirements: ${s.requirements.join(", ") || "none (foundation)"}`,
        `Depends on: ${s.dependsOn.map((d) => ref(d, n)).join(", ") || "none"}`,
        `Repos: ${s.repos.join(", ")}  |  Wave: ${s.wave}  |  Points: ${s.points}`,
        ...(s.splitFrom ? ["", `Split from ${ref(s.splitFrom, n)}`] : []),
      ].join("\n"),
      ...storyView(s),
    });
  }
  return out;
}

const same = (a: WorkItem, d: Desired, body: string): WorkItemPatch => {
  const p: WorkItemPatch = {};
  if (a.title !== d.title) p.title = d.title;
  if (a.body !== body) p.body = body;
  if (a.state !== d.state) p.state = d.state;
  if (a.blocked !== d.blocked) p.blocked = d.blocked;
  if (d.closed !== false && !a.closed) p.closed = d.closed;
  if (d.closed === false && a.closed) p.closed = false;
  return p;
};

/**
 * Make the board match the plan. The board is read first, so running this again (or after a
 * crash, or after a replan) creates nothing twice and deletes nothing. Items are matched by CLI ID.
 */
export interface SyncBoardInput {
  root: string;
  engine: Engine;
  provider: Provider;
  spec: ProductSpec;
  plan: Plan;
  /** How long to wait before trusting a fresh listing after an unfinished create (GitHub's list lags). */
  settleMs?: number;
}

const LOCK_STALE_MS = 15 * 60 * 1000;

/** One sync at a time per workspace: two at once both see "missing" and both create. */
function acquireLock(root: string): () => void {
  const dir = join(root, ".mvpb");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "board-sync.lock");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return () => {
        try {
          unlinkSync(path);
        } catch {
          /* already gone */
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let age = 0;
      try {
        age = Date.now() - statSync(path).mtimeMs;
      } catch {
        continue; // released between the two calls
      }
      if (age < LOCK_STALE_MS) {
        throw new Error("Another `mvpb` board sync is running in this workspace. Wait for it to finish, then run again.");
      }
      try {
        unlinkSync(path); // left behind by a crashed run
      } catch {
        /* someone else cleaned it */
      }
    }
  }
  throw new Error("Could not take the board-sync lock (.mvpb/board-sync.lock).");
}

export async function syncBoard(i: SyncBoardInput): Promise<BoardSyncResult> {
  const release = acquireLock(i.root);
  try {
    return await syncBoardLocked(i);
  } finally {
    release();
  }
}

async function syncBoardLocked(i: SyncBoardInput): Promise<BoardSyncResult> {
  const state = i.engine.state;
  const repos = state.setup["repos"] as Record<string, { owner: string; name: string }> | undefined;
  const target = repos?.[String(state.setup["layout"]) === "separate" ? "spec" : "main"];
  if (!target) throw new Error("Setup has not been applied; run mvpb setup apply.");
  const repo: RepoRef = { owner: target.owner, name: target.name };
  const info = state.setup["boardInfo"] as { id: string; url: string } | undefined;
  const board: BoardRef | undefined = info ? { id: info.id, url: info.url, title: String(state.setup["name"] ?? "") } : undefined;

  const result: BoardSyncResult = { created: [], updated: [], closed: [], unchanged: 0, orphans: [], duplicates: [] };
  const existing = new Map<string, WorkItem>();
  for (const it of await i.provider.listWorkItems(repo)) {
    if (existing.has(it.cliId)) result.duplicates.push(it.cliId);
    else existing.set(it.cliId, it);
  }
  const log = new ActionLog(i.root);
  const numbers = new Map<string, number>([...existing].map(([id, it]) => [id, it.number]));
  const urls = new Map<string, string>([...existing].map(([id, it]) => [id, it.url]));
  const n = (id: string) => numbers.get(id);

  const desired = buildDesired(i.spec, i.plan, state.stories);
  const have = new Map(existing);

  // Pass 1: create what is missing, parents first, so every item has a number before bodies link to it.
  for (const d of desired) {
    if (have.has(d.cliId)) continue;
    const key = actionKey(state.buildId, "board", d.cliId);
    const logged = log.get(key);
    if (logged) {
      // created in an earlier run that did not finish; the listing may lag, so do not create it again
      numbers.set(d.cliId, Number(logged));
      continue;
    }
    // A "pending" mark is written before the create. If it is still there without a result, an
    // earlier run died (or timed out) around the create, so the issue may exist but not be listed
    // yet: wait, list again, and adopt it instead of creating a second one.
    const pendingKey = actionKey(state.buildId, "board", `${d.cliId}:pending`);
    if (log.get(pendingKey)) {
      await new Promise((r) => setTimeout(r, i.settleMs ?? 3000));
      const fresh = (await i.provider.listWorkItems(repo)).find((it) => it.cliId === d.cliId);
      if (fresh) {
        log.record(key, String(fresh.number));
        numbers.set(d.cliId, fresh.number);
        urls.set(d.cliId, fresh.url);
        have.set(d.cliId, fresh);
        continue;
      }
    } else {
      log.record(pendingKey, "pending");
    }
    const parentNumber = d.parent ? n(d.parent) : undefined;
    const created = await i.provider.createWorkItem(repo, board, {
      kind: d.kind, cliId: d.cliId, title: d.title, body: d.body(n), state: d.state,
      ...(parentNumber ? { parent: { number: parentNumber } } : {}),
    });
    log.record(key, String(created.number));
    numbers.set(d.cliId, created.number);
    urls.set(d.cliId, created.url);
    have.set(d.cliId, created);
    result.created.push(d.cliId);
  }

  // Pass 2: bring every item up to date. Closings come last, once every number is known, so
  // "split into S-004 (#12)" can link the replacements.
  const closings: { cliId: string; number: number; d: Desired }[] = [];
  for (const d of desired) {
    const cur = have.get(d.cliId);
    if (!cur) continue;
    const { closed, ...rest } = same(cur, d, d.body(n));
    if (Object.keys(rest).length > 0) {
      await i.provider.updateWorkItem(repo, cur.number, rest, board);
      if (!result.created.includes(d.cliId)) result.updated.push(d.cliId);
    } else if (closed === undefined && !result.created.includes(d.cliId)) {
      result.unchanged++;
    }
    if (closed !== undefined) closings.push({ cliId: d.cliId, number: cur.number, d });
  }
  for (const c of closings) {
    const reopen = c.d.closed === false;
    await i.provider.updateWorkItem(
      repo,
      c.number,
      reopen ? { closed: false } : { closed: c.d.closed, ...(c.d.closeComment ? { comment: c.d.closeComment(n) } : {}) },
      board,
    );
    if (!reopen) result.closed.push(c.cliId);
    if (!result.created.includes(c.cliId) && !result.updated.includes(c.cliId)) result.updated.push(c.cliId);
  }

  const wanted = new Set(desired.map((d) => d.cliId));
  result.orphans = [...existing.keys()].filter((id) => !wanted.has(id));

  // remember where each story lives, and the epics and features, so verify can check them
  const storyPatch: Record<string, Partial<Story>> = {};
  for (const s of Object.values(state.stories)) {
    const num = numbers.get(s.id);
    if (num) storyPatch[s.id] = { externalId: String(num), externalUrl: urls.get(s.id) ?? `${s.externalUrl ?? ""}` };
  }
  i.engine.updateStories(storyPatch);
  i.engine.updateSetup({
    boardItems: Object.fromEntries(desired.filter((d) => d.kind !== "story").map((d) => [d.cliId, { number: numbers.get(d.cliId), url: urls.get(d.cliId) }])),
  });
  return result;
}
