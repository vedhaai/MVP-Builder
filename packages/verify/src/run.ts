import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { MvpbConfig } from "./config.js";
import { addCounts, emptyCounts, parseReport, type Counts } from "./reporters.js";

export interface CommandResult {
  code: number;
  output: string;
}

export type CommandRunner = (
  command: string,
  opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
) => Promise<CommandResult>;

export interface StepResult {
  name: string;
  command: string;
  ok: boolean;
  exitCode: number;
  durationMs: number;
  /** Last part of the output, for the agent to read when a check fails. */
  outputTail: string;
  detail?: string;
}

export interface CheckReport {
  ok: boolean;
  steps: StepResult[];
  tests: { unit?: Counts; e2e?: Counts };
}

const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE_?KEY)/i;

/**
 * The environment for commands that run agent-written code. Credentials never reach them:
 * anything secret-looking and any git auth configuration is removed; mvpb.json's own env is added.
 */
export function scrubEnv(base: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (SECRET_NAME.test(k) || k.startsWith("GIT_CONFIG_") || k === "GIT_ASKPASS") continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

/**
 * Stops the shell AND everything it started. `child.kill()` ends only the shell: a dev server or a test
 * watcher under it lives on. Windows has `taskkill /T`; elsewhere the command gets its own process group.
 */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // the group is already gone
  }
}

export const shellRunner: CommandRunner = (command, { cwd, env, timeoutMs }) =>
  new Promise((resolve) => {
    const posix = process.platform !== "win32";
    const child = spawn(command, { cwd, env, shell: true, detached: posix });
    let output = "";
    const keep = (d: Buffer) => {
      output = (output + d.toString()).slice(-60_000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    // a process group of its own no longer gets the terminal's Ctrl+C, so pass it on
    const onSignal = (signal: NodeJS.Signals) => {
      killTree(child);
      process.kill(process.pid, signal);
    };
    const signals: NodeJS.Signals[] = posix ? ["SIGINT", "SIGTERM", "SIGHUP"] : [];
    for (const s of signals) process.once(s, onSignal);
    const done = (result: CommandResult) => {
      clearTimeout(timer);
      for (const s of signals) process.removeListener(s, onSignal);
      resolve(result);
    };
    const timer = setTimeout(() => {
      killTree(child);
      // do not wait for "close": something that escaped the kill may still hold the pipes open
      child.stdout.destroy();
      child.stderr.destroy();
      done({ code: 124, output: `${output}\nStopped: the command was still running after ${Math.round(timeoutMs / 1000)}s.` });
    }, timeoutMs);
    child.on("error", (e) => done({ code: 1, output: output + String(e) }));
    child.on("close", (code) => done({ code: code ?? 1, output }));
  });

export interface RunOptions {
  cwd: string;
  run?: CommandRunner;
  /** Start local services (docker compose). Off in CI, which provides its own. */
  withServices?: boolean;
  skipE2e?: boolean;
  /** Reset local services first (down with volumes, then up): the final test run starts clean. */
  fresh?: boolean;
  /** Run only these steps (install is always needed before the others). */
  only?: ("install" | "migrate" | "lint" | "typecheck" | "unit" | "e2e")[];
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

const tail = (s: string, n = 4000) => (s.length > n ? s.slice(-n) : s).trim();

/**
 * Runs the repo's declared checks in order and stops at the first failure.
 * A test step passes only if the command succeeded AND its reports show tests ran and none failed;
 * a missing report, zero tests, or any failure is a failed step, whatever the exit code said.
 */
export async function runChecks(config: MvpbConfig, opts: RunOptions): Promise<CheckReport> {
  const run = opts.run ?? shellRunner;
  const env = scrubEnv(opts.env ?? process.env, config.env);
  const timeoutMs = opts.timeoutMs ?? 15 * 60_000;
  const steps: StepResult[] = [];
  const tests: CheckReport["tests"] = {};

  async function exec(name: string, command: string): Promise<StepResult> {
    const started = Date.now();
    const res = await run(command, { cwd: opts.cwd, env, timeoutMs });
    const r: StepResult = {
      name,
      command,
      ok: res.code === 0,
      exitCode: res.code,
      durationMs: Date.now() - started,
      outputTail: tail(res.output),
    };
    steps.push(r);
    return r;
  }

  async function testStep(name: "unit" | "e2e", spec: NonNullable<MvpbConfig["unit"]>): Promise<boolean> {
    if (spec.reports.length) {
      // stale reports from an earlier run must not count
      for (const r of spec.reports) {
        const p = join(opts.cwd, r.path);
        mkdirSync(dirname(p), { recursive: true });
        rmSync(p, { force: true });
      }
    }
    if ("setup" in spec && spec.setup && !(await exec(`${name} setup`, spec.setup)).ok) return false;
    const step = await exec(name, spec.command);
    let counts = emptyCounts();
    const problems: string[] = [];
    for (const r of spec.reports) {
      const p = join(opts.cwd, r.path);
      if (!existsSync(p)) {
        problems.push(`missing report ${r.path}`);
        continue;
      }
      try {
        counts = addCounts(counts, parseReport(r, readFileSync(p, "utf8")));
      } catch {
        problems.push(`unreadable report ${r.path}`);
      }
    }
    tests[name] = counts;
    if (spec.reports.length === 0) problems.push("no reports declared in mvpb.json, so results cannot be measured");
    else if (counts.total === 0) problems.push("no tests ran");
    if (counts.failed > 0) problems.push(`${counts.failed} failing`);
    if (step.ok && problems.length) {
      step.ok = false;
      step.detail = problems.join("; ");
    }
    return step.ok;
  }

  const want = (s: NonNullable<RunOptions["only"]>[number]) => !opts.only || opts.only.includes(s);
  const ok =
    (!opts.fresh || !config.fresh || (await exec("fresh environment", config.fresh)).ok) &&
    (!opts.withServices || !config.services || (await exec("services", config.services)).ok) &&
    (await exec("install", config.install)).ok &&
    (!want("migrate") || !config.migrate || (await exec("migrate", config.migrate)).ok) &&
    (!want("lint") || (await exec("lint", config.lint)).ok) &&
    (!want("typecheck") || (await exec("typecheck", config.typecheck)).ok) &&
    (!want("unit") || (await testStep("unit", config.unit))) &&
    (!want("e2e") || opts.skipE2e || !config.e2e || (await testStep("e2e", config.e2e)));

  return { ok, steps, tests };
}

export function summarize(report: CheckReport): string {
  const lines = report.steps.map(
    (s) => `${s.ok ? "PASS" : "FAIL"}  ${s.name}  (${(s.durationMs / 1000).toFixed(1)}s)${s.detail ? `  ${s.detail}` : ""}`,
  );
  const t = (label: string, c?: Counts) => (c ? [`${label}: ${c.passed}/${c.total} passed, ${c.failed} failed, ${c.skipped} skipped`] : []);
  return [...lines, ...t("unit tests", report.tests.unit), ...t("e2e tests", report.tests.e2e), report.ok ? "All checks passed." : "Checks failed."].join("\n");
}
