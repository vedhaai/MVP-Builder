/**
 * Autopilot (spec section 17): MVP Builder drives a headless coding agent itself, so a build
 * runs without someone typing /mvpb:continue. The CLI stays the state machine: CLI-owned steps
 * (board sync, publish, final testing, handover, merging) run in process; only steps that need
 * thinking and coding go to the agent, one step at a time. Steps that belong to the USER (plan
 * and design approval, setup answers, overrides) are never automated: the run stops and says so.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

export type AgentError =
  /** 429 with a retry-after: wait that long and go on. */
  | { kind: "rate_limit"; retryAfterMs: number }
  /** The usage/token limit was hit and the message says when it resets (epoch ms): wait for it, then go on. */
  | { kind: "usage_limit"; resetAt: number; message: string }
  /** 429 without a retry-after: the spend limit. Stop and tell the user. */
  | { kind: "spend_cap"; message: string }
  /** 529 overloaded or 5xx: back off with jitter. */
  | { kind: "overloaded"; message: string }
  | { kind: "auth"; message: string }
  /** The agent ran but could not finish the step. */
  | { kind: "failed"; message: string };

export interface AgentResult {
  ok: boolean;
  text: string;
  costUsd?: number;
  error?: AgentError;
}

export interface AgentRunner {
  run(prompt: string, opts: { cwd: string; maxTurns: number }): Promise<AgentResult>;
}

/** Runs an mvpb command in process and returns its exit code and output. */
export type MvpbRunner = (args: string[]) => Promise<{ code: number; text: string }>;

export type AutopilotOutcome =
  | { status: "complete"; spentUsd: number }
  | { status: "needs-user"; reason: string; spentUsd: number }
  | { status: "stopped"; reason: string; spentUsd: number };

export interface AutopilotOptions {
  root: string;
  mvpb: MvpbRunner;
  agent: AgentRunner;
  /** Where the role files are (default: the Claude Code location). */
  rolesDir?: string;
  /** Whether the agent has project subagents (default true). */
  subagents?: boolean;
  /** The product requirement (text, or @path) for the first step. */
  requirement?: string;
  /** Accept the default for every setup question (the user chose this by passing the flag). */
  acceptSetupDefaults?: boolean;
  maxBudgetUsd?: number;
  maxIterations?: number;
  /** Turns the agent may use for one step. */
  maxTurns?: number;
  /** How long to wait between checks while CI runs. */
  pollMs?: number;
  /** Longest single rate-limit wait we accept. Longer: stop and say when to resume. */
  maxRateLimitWaitMs?: number;
  /** Longest wait for a usage/token limit to reset (default 12 hours). Longer: stop and say when it resets. */
  maxUsageLimitWaitMs?: number;
  /** Extra time after the announced reset before resuming (default 1 minute). */
  usageLimitBufferMs?: number;
  /**
   * At the plan and design approval, wait for the user to run `mvpb approve` (in their own terminal)
   * and carry on by itself, instead of stopping. The approval is still only ever given by the user.
   */
  waitForApproval?: boolean;
  /** Longest wait for an approval (default 24 hours). Longer: stop; run it again after approving. */
  maxApprovalWaitMs?: number;
  /** How often to look for the approval (default 20 seconds). */
  approvalPollMs?: number;
  /**
   * A limit that names no reset time (for example a subscription window): wait and try again instead of
   * stopping, for up to the usage-limit wait. Off by default, because for an API key it is a spend cap.
   */
  retryUnknownLimits?: boolean;
  /** Wait between those retries (default 30 minutes). */
  unknownLimitRetryMs?: number;
  /** The clock; injectable for tests. */
  now?: () => number;
  /** How many outages in a row before giving up. */
  maxOverloadedRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  log?: (line: string) => void;
}

interface Next {
  kind: string;
  step?: string;
  role?: string;
  description?: string;
  outputs?: string[];
  storyId?: string;
  wave?: number;
  awaitingMerge?: boolean;
  reason?: string;
  issues?: string[];
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `mvpb next --json` may print board messages before the JSON; the object is the last top-level `{`. */
export function parseNext(text: string): Next | undefined {
  const at = text.lastIndexOf("\n{");
  const start = at >= 0 ? at + 1 : text.startsWith("{") ? 0 : -1;
  if (start < 0) return undefined;
  try {
    return JSON.parse(text.slice(start)) as Next;
  } catch {
    return undefined;
  }
}

/** The `mvpb done` arguments that finish the step or story `n` describes. */
export function doneArgs(n: Next): string[] {
  return n.storyId ? ["done", n.storyId] : n.step === "wave-review" ? ["done", "wave-review", "--wave", String(n.wave)] : ["done", String(n.step)];
}

export function agentPrompt(n: Next, requirement: string | undefined, rolesDir = ".claude/skills/mvpb", subagents = true, previousIssue?: string, techDecidedBySetup = false): string {
  const subject = n.storyId ? `story ${n.storyId}` : `step "${n.step}"`;
  const done = `mvpb ${doneArgs(n).join(" ")}`;
  const lines = [
    "You are running unattended inside MVP Builder's autopilot. Nobody can answer questions: make sensible assumptions and write them into the artifact you produce (for the product spec, its assumptions list). Never ask the user anything.",
    `The workspace is the current folder. The CLI says the next step is ${subject}, role ${n.role}${n.wave !== undefined ? `, wave ${n.wave}` : ""}.`,
    `Read ${rolesDir}/roles/${n.role}.md and follow it with the common rules. Do ONLY this step. ${n.outputs?.length ? `Write exactly these output files: ${n.outputs.join(", ")}.` : ""} Then run \`${done}\` (run \`mvpb next --json\` first if you need the details). If it reports errors, fix them and run it again. Then stop.`,
    "Never push, merge or touch credentials; the CLI does all of that.",
    // each failed `mvpb done` on a story counts toward blocking it: five blind retries block the story without a fix
    "If `mvpb done` reports a failure, read what it reports, change the code or test to fix exactly that, commit, and only then run `mvpb done` again. Never run it twice without a new commit in between.",
    // Claude Code refuses, with no way to allow it, a command that changes folder and runs git in one go, and anything it cannot split into allowed pieces
    "Shell rules here: run ONE simple command per call. Never chain commands (no `;`, `&&`, `|` pipelines, no `cd` followed by git). The repositories are subfolders of the workspace: run `git -C <repo-folder> ...` and `npm --prefix <repo-folder> ...` from the workspace instead of changing into them, and pass file paths relative to the workspace.",
  ];
  if (previousIssue) lines.push(`A previous attempt at this step ended without it being marked done. When the CLI checked it, \`${done}\` reported:
${previousIssue}
The files from that attempt may already be there: fix exactly what it reports instead of starting over, then run \`${done}\`.`);
  // With the setup defaults accepted, the stack is fixed later (and from the requirement's own words, if it names one).
  // A plan that announces "a static site, no backend" then contradicts the design and fails its review.
  if (techDecidedBySetup && (n.step === "intake" || n.step === "plan")) {
    lines.push("The technology is decided later by the setup step, not by you. Do not write that the product is a static site, has no backend or database, or uses any particular stack, unless the requirement itself says so. Describe features, pages and user journeys only.");
  }
  if (n.role === "reviewer" && subagents) lines.push("Do not review in this session: delegate to the mvpb-reviewer subagent, then save its JSON where the CLI expects it.");
  if (n.step === "intake" && requirement) {
    lines.push(requirement.startsWith("@") ? `The requirement is in the file ${requirement.slice(1)}: read it and save it verbatim as requirement.md.` : `The requirement is: ${requirement}`);
  }
  return lines.join("\n");
}

/** The requirement an earlier run saved (.mvpb/draft/requirement.md), so a resume does not need it passed again. */
function savedRequirement(root: string): string | undefined {
  try {
    const t = readFileSync(join(root, ".mvpb", "draft", "requirement.md"), "utf8").trim();
    return t || undefined;
  } catch {
    return undefined;
  }
}

export async function runAutopilot(o: AutopilotOptions): Promise<AutopilotOutcome> {
  const sleep = o.sleep ?? realSleep;
  const random = o.random ?? Math.random;
  const log = o.log ?? (() => {});
  const pollMs = o.pollMs ?? 30_000;
  const maxWait = o.maxRateLimitWaitMs ?? 60 * 60_000;
  const maxUsageWait = o.maxUsageLimitWaitMs ?? 12 * 60 * 60_000;
  const usageBuffer = o.usageLimitBufferMs ?? 60_000;
  const now = o.now ?? Date.now;
  const maxApprovalWait = o.maxApprovalWaitMs ?? 24 * 60 * 60_000;
  const approvalPoll = o.approvalPollMs ?? 20_000;
  const unknownRetry = o.unknownLimitRetryMs ?? 30 * 60_000;
  let unknownLimitSince: number | undefined;
  let spent = 0;
  let waits = 0;
  let lastKey = "";
  let sameCount = 0;
  /** The step for which autopilot already ran `mvpb done` itself, and what that said when it failed. */
  let autoDoneKey = "";
  /** The requirement: what was passed, else what an earlier run already saved in the workspace. */
  let requirement = o.requirement;
  let lastAgentText = "";
  let doneIssue: string | undefined;

  const out = (r: Omit<AutopilotOutcome, "spentUsd"> & { reason?: string }): AutopilotOutcome => ({ ...r, spentUsd: spent }) as AutopilotOutcome;
  const stopped = (reason: string) => out({ status: "stopped", reason });
  const needsUser = (reason: string) => out({ status: "needs-user", reason });

  /** CLI commands whose output starts with WAITING/FAILED/MERGED (publish, handover). */
  async function runPublishing(args: string[]): Promise<"go" | "wait" | AutopilotOutcome> {
    const r = await o.mvpb(args);
    const status = /(?:^|\n)(WAITING|FAILED|MERGED):/.exec(r.text)?.[1];
    if (status === "WAITING") return "wait";
    if (status === "FAILED" || (r.code !== 0 && status !== "MERGED")) return stopped(`mvpb ${args.join(" ")} failed: ${r.text.trim().split("\n").slice(-3).join(" ")}`);
    return "go";
  }

  for (let i = 0; i < (o.maxIterations ?? 500); i++) {
    const nx = await o.mvpb(["next", "--json"]);
    const n = parseNext(nx.text);
    if (!n) return stopped(`mvpb next gave no usable answer: ${nx.text.trim().split("\n").slice(-2).join(" ")}`);
    if (n.kind === "complete") return out({ status: "complete" });
    if (n.kind === "verify-failed") return needsUser(`The workspace does not match the record: ${(n.issues ?? []).join("; ")}. Fix it (mvpb resolve keep|include|discard, or mvpb verify), then run mvpb run again.`);
    if (n.kind === "paused") return needsUser(n.reason ?? "The build is paused and needs your decision.");
    if (n.kind !== "step") return stopped(`Unexpected answer from mvpb next: ${n.kind}`);

    // --- steps that belong to the user
    if (n.role === "user") {
      const isApproval = n.step === "approve" || n.step === "design-approve";
      if (!o.waitForApproval || !isApproval) return needsUser(`This step is yours: run \`mvpb approve\` in your own terminal (${n.step}). Autopilot never approves for you.`);
      log(`APPROVAL NEEDED: the ${n.step === "approve" ? "plan" : "design"} is ready. Run \`mvpb approve\` in your own terminal. Autopilot waits and carries on by itself once you have.`);
      const until = now() + maxApprovalWait;
      for (;;) {
        await sleep(approvalPoll);
        const c = parseNext((await o.mvpb(["next", "--json"])).text);
        if (c && !(c.kind === "step" && c.role === "user" && c.step === n.step)) break;
        if (now() > until) return needsUser(`Still waiting for your approval (${n.step}) after ${Math.round(maxApprovalWait / 3_600_000)} hours. Run \`mvpb approve\` in your own terminal, then run autopilot again.`);
      }
      log("Approved. Carrying on.");
      continue;
    }
    if (n.step === "setup") {
      if (!o.acceptSetupDefaults) return needsUser("The setup questions are yours to answer. Run /mvpb:continue in your coding agent, or pass --accept-setup-defaults to accept every default.");
      const d = await o.mvpb(["setup", "defaults"]);
      if (d.code !== 0) return needsUser(`Setup needs you: ${d.text.trim().split("\n").slice(-2).join(" ")}`);
      const a = await o.mvpb(["setup", "apply"]);
      if (a.code !== 0) return stopped(`mvpb setup apply failed: ${a.text.trim().split("\n").slice(-3).join(" ")}`);
      log("Setup applied with the defaults.");
      continue;
    }

    // --- steps the CLI performs itself
    let cliArgs: string[] | undefined;
    if (n.step === "board-sync") cliArgs = ["board", "sync"];
    else if (n.step === "final-testing" && n.role === "cli") cliArgs = n.description?.includes("mvpb test start") ? ["test", "start"] : ["test", "final"];
    else if (n.awaitingMerge && n.storyId) cliArgs = ["done", n.storyId];
    if (cliArgs) {
      log(`mvpb ${cliArgs.join(" ")}`);
      const r = await o.mvpb(cliArgs);
      if (cliArgs[0] === "test" && cliArgs[1] === "final" && r.code === 0 && /mvpb done final-testing/.test(r.text)) {
        const d = await o.mvpb(["done", "final-testing"]);
        if (d.code !== 0) return stopped(`mvpb done final-testing failed: ${d.text.trim().split(/\r?\n/).slice(-2).join(" ")}`);
      }
      if (/Waiting for CI/.test(r.text)) {
        if (++waits > 200) return stopped("CI has not finished after a very long wait.");
        await sleep(pollMs);
      }
      continue;
    }
    if (n.step === "publish-design" || n.step === "handover") {
      const r = await runPublishing(n.step === "handover" ? ["handover"] : ["publish"]);
      if (r === "wait") {
        if (++waits > 200) return stopped("The required check has not finished after a very long wait.");
        log("Waiting for the required check...");
        await sleep(pollMs);
        continue;
      }
      if (r !== "go") return r;
      continue;
    }

    // --- steps that need the agent
    if (n.step === "intake" && !requirement) requirement = savedRequirement(o.root);
    if (n.step === "intake" && !requirement) return needsUser("Pass the product requirement with --requirement <text or @file>.");
    const key = `${n.step}|${n.storyId ?? ""}|${n.wave ?? ""}`;
    sameCount = key === lastKey ? sameCount + 1 : 1;
    lastKey = key;
    if (key !== autoDoneKey) doneIssue = undefined;
    // The agent ran on this step and the CLI has not moved on: it probably finished the files but never got to
    // `mvpb done` (a denied command, a spent turn limit). Do that for it once, rather than redoing the whole step.
    // Not for stories: a failed `mvpb done <story>` counts toward blocking the story, so the agent owns those.
    if (sameCount > 1 && !n.storyId && autoDoneKey !== key) {
      autoDoneKey = key;
      const d = await o.mvpb(doneArgs(n));
      if (d.code === 0) {
        log(`The agent did not finish ${n.step}, but its files pass: ran \`mvpb ${doneArgs(n).join(" ")}\` for it.`);
        continue;
      }
      doneIssue = d.text.trim().split(/\r?\n/).slice(-12).join("\n").slice(-1500);
      const again = parseNext((await o.mvpb(["next", "--json"])).text);
      if (!again || again.kind !== "step" || `${again.step}|${again.storyId ?? ""}|${again.wave ?? ""}` !== key) {
        // not a failure to finish: the CLI acted on the work (a failed review, for one, sends the build back to design)
        log(`mvpb ${doneArgs(n).join(" ")}: ${doneIssue.split("\n")[0] ?? ""}`);
        continue;
      }
      log(`mvpb ${doneArgs(n).join(" ")} did not pass yet; the agent is given what it reported.`);
    }
    if (sameCount > 5) {
      const why = [
        doneIssue ? `\`mvpb ${doneArgs(n).join(" ")}\` reported:\n${doneIssue}` : "",
        lastAgentText ? `The agent's last message: ${lastAgentText}` : "",
      ].filter(Boolean).join("\n");
      return stopped(`The agent has run ${sameCount - 1} times on ${n.storyId ?? n.step} but the CLI has not moved on: ${n.description ?? ""}${why ? `\n${why}` : ""}`);
    }

    log(`Agent: ${n.storyId ?? n.step} (${n.role})`);
    let outage = 0;
    let failures = 0;
    for (;;) {
      const r = await o.agent.run(agentPrompt(n, requirement, o.rolesDir, o.subagents, autoDoneKey === key ? doneIssue : undefined, o.acceptSetupDefaults === true), { cwd: o.root, maxTurns: o.maxTurns ?? 60 });
      spent += r.costUsd ?? 0;
      lastAgentText = r.text.trim().replace(/\s+/g, " ").slice(-350);
      if (o.maxBudgetUsd !== undefined && spent > o.maxBudgetUsd) {
        return stopped(`The budget of $${o.maxBudgetUsd} is used up ($${spent.toFixed(2)} spent). Raise it with --max-budget-usd and run mvpb run again.`);
      }
      if (r.ok) {
        unknownLimitSince = undefined;
        break;
      }
      const e = r.error ?? { kind: "failed" as const, message: r.text };
      if (e.kind === "rate_limit") {
        if (e.retryAfterMs > maxWait) return stopped(`The API asks to wait ${Math.round(e.retryAfterMs / 60000)} minutes (rate limit). Run mvpb run again after that.`);
        log(`Rate limited: waiting ${Math.ceil(e.retryAfterMs / 1000)}s, then resuming.`);
        await sleep(e.retryAfterMs);
        continue;
      }
      if (e.kind === "usage_limit") {
        const wake = e.resetAt + usageBuffer;
        const resets = new Date(e.resetAt).toLocaleString();
        if (wake - now() > maxUsageWait) {
          return stopped(`The usage limit was reached and resets at ${resets}, which is more than ${Math.round(maxUsageWait / 3_600_000)} hours away: ${e.message} Run mvpb run again after that (or raise --max-usage-wait-hours). Nothing was lost.`);
        }
        log(`Usage limit reached. It resets at ${resets}; waiting, then resuming ${n.storyId ?? n.step} automatically. (Keep this terminal open.)`);
        // wait on the clock, not on a summed timer, so a sleeping laptop wakes up at the right time
        for (let left = wake - now(); left > 0; left = wake - now()) await sleep(Math.min(left, 15 * 60_000));
        log("The usage limit has reset. Resuming.");
        continue;
      }
      if (e.kind === "spend_cap" && o.retryUnknownLimits) {
        unknownLimitSince ??= now();
        if (now() - unknownLimitSince + unknownRetry > maxUsageWait) {
          return stopped(`A usage limit was reached and it did not reset within ${Math.round(maxUsageWait / 3_600_000)} hours: ${e.message} Run mvpb run again later (or raise --max-usage-wait-hours). Nothing was lost.`);
        }
        log(`A usage limit was reached and it names no reset time (${e.message.slice(0, 120)}). Trying again in ${Math.round(unknownRetry / 60_000)} minutes, by itself. (Keep this terminal open.)`);
        for (let left = unknownRetry; left > 0; left -= 15 * 60_000) await sleep(Math.min(left, 15 * 60_000));
        continue;
      }
      if (e.kind === "spend_cap") return stopped(`The API spend limit was reached: ${e.message} Raise the limit in the Anthropic console, then run mvpb run again. Nothing was lost.`);
      if (e.kind === "auth") return stopped(`The API key was rejected: ${e.message}`);
      if (e.kind === "overloaded") {
        if (++outage > (o.maxOverloadedRetries ?? 6)) return stopped(`The API stayed unavailable after ${outage - 1} retries: ${e.message} Run mvpb run again later.`);
        const base = Math.min(1000 * 2 ** outage, 120_000);
        const delay = Math.round(base / 2 + random() * (base / 2));
        log(`API unavailable (${e.message}); retrying in ${Math.ceil(delay / 1000)}s.`);
        await sleep(delay);
        continue;
      }
      if (++failures >= 2) return stopped(`The agent could not complete ${n.storyId ?? n.step}: ${e.message}`);
      log(`The agent did not finish (${e.message}); trying once more.`);
    }
  }
  return stopped("Reached the iteration limit.");
}
