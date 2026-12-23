import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { shellRunner } from "../src/run.js";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a command that does not finish is stopped with everything it started", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mvpb-timeout-"));
  try {
    // the program is a grandchild of the runner (shell, then node), like a dev server under `pnpm test`
    writeFileSync(join(dir, "stay.cjs"), 'require("fs").writeFileSync("pid", String(process.pid)); console.log("started"); setTimeout(() => {}, 60000);');
    const started = Date.now();
    const r = await shellRunner("node stay.cjs && node -v", { cwd: dir, env: process.env, timeoutMs: 3000 });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(r.code).toBe(124);
    expect(r.output).toContain("started");
    expect(r.output).toContain("still running after 3s");
    expect(existsSync(join(dir, "pid"))).toBe(true);
    const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
    await expect.poll(() => alive(pid), { timeout: 5000 }).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}, 30_000);

test("a command that finishes in time keeps its own exit code and output", async () => {
  const r = await shellRunner("node -v", { cwd: ".", env: process.env, timeoutMs: 30_000 });
  expect(r.code).toBe(0);
  expect(r.output).toMatch(/^v\d+/);
});
