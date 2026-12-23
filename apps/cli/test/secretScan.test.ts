import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { MemoryTokenStore, runGit } from "@mvpb/providers-core";
import { pushBranch } from "../src/push.js";
import { describeFindings, scanOutgoing } from "../src/secretScan.js";

// built from pieces so this file is not itself a "secret" to any scanner
const STRIPE = "sk_" + "live_" + "a1B2c3D4e5F6g7H8i9J0k1L2";
const GH = "gh" + "p_" + "A".repeat(36);

let dir: string;
const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "pipe" }).toString();
const commit = (files: Record<string, string>, msg = "c") => {
  for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, f), c);
  g("add", "-A");
  g("commit", "-qm", msg);
};
const scan = () => scanOutgoing(runGit, dir, "feature");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mvpb-secret-"));
  g("init", "-q", "-b", "feature");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("pre-push secret block", () => {
  test("clean code passes", async () => {
    commit({ "app.ts": "export const x = 1;\n", "README.md": "# hi\n" });
    expect(await scan()).toEqual([]);
  });
  test("a key in code is found with its file, line and kind, and never its value", async () => {
    commit({ "app.ts": `const a = 1;\nconst stripe = "${STRIPE}";\n` });
    const f = await scan();
    expect(f).toEqual([{ file: "app.ts", line: 2, kind: "Stripe key" }]);
    expect(describeFindings(f)).toContain("app.ts:2: Stripe key");
    expect(describeFindings(f)).not.toContain(STRIPE);
  });
  test("a key added and removed in the same push is still found: it is in the history", async () => {
    commit({ "a.ts": `token = "${GH}"\n` }, "add");
    commit({ "a.ts": "token = process.env.TOKEN\n" }, "remove");
    expect((await scan()).map((x) => x.kind)).toContain("GitHub token");
  });
  test(".env is blocked, .env.example is not", async () => {
    commit({ ".env": "PORT=3000\n", ".env.example": "PORT=3000\n" });
    const f = await scan();
    expect(f).toEqual([{ file: ".env", kind: "a file that holds secrets" }]);
  });
  test("private key files and credentials are blocked", async () => {
    commit({ "deploy.pem": "x\n", "credentials.json": "{}\n" });
    expect((await scan()).map((x) => x.file).sort()).toEqual(["credentials.json", "deploy.pem"]);
  });
  test("a key added while a file is renamed is found, and so is a file renamed to .env", async () => {
    const body = Array.from({ length: 30 }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n";
    commit({ "a.ts": body, "settings.txt": "PORT=3000\n" }, "base");
    g("update-ref", "refs/remotes/origin/feature", "HEAD");
    g("mv", "a.ts", "b.ts");
    g("mv", "settings.txt", ".envrc");
    commit({ "b.ts": `${body}const k = "${STRIPE}";\n` }, "rename");
    expect(await scan()).toEqual(expect.arrayContaining([{ file: "b.ts", line: 31, kind: "Stripe key" }, { file: ".envrc", kind: "a file that holds secrets" }]));
  });
  test("a key typed in while resolving a merge conflict is found", async () => {
    commit({ "a.ts": "export const x = 1;\n" }, "base");
    g("checkout", "-qb", "other");
    commit({ "a.ts": "export const x = 2;\n" }, "theirs");
    g("checkout", "-q", "feature");
    commit({ "a.ts": "export const x = 3;\n" }, "ours");
    expect(() => g("merge", "other")).toThrow();
    commit({ "a.ts": `export const x = "${STRIPE}";\n` }, "merge");
    expect((await scan()).map((x) => x.kind)).toEqual(["Stripe key"]);
  });
  test("when git cannot show the commits, the push is refused rather than let through", async () => {
    commit({ "a.ts": "export const x = 1;\n" });
    g("remote", "add", "origin", "https://example.invalid/x/y.git");
    const broken: typeof runGit = async (args, o) => (args[0] === "log" ? { code: 128, stdout: "", stderr: "fatal: bad object" } : runGit(args, o));
    const r = await pushBranch({ repoDir: dir, store: new MemoryTokenStore(), git: broken });
    expect(r.ok).toBe(false);
    expect(r.output).toContain("could not run");
  });
  test("a marked fake is allowed", async () => {
    commit({ "t.ts": `const fake = "${STRIPE}"; // mvpb:allow-secret\n` });
    expect(await scan()).toEqual([]);
  });
  test("only what is not on the remote yet is scanned", async () => {
    commit({ "old.ts": `const s = "${STRIPE}";\n` }, "old");
    g("update-ref", "refs/remotes/origin/feature", "HEAD"); // the remote already has it
    commit({ "new.ts": "export const y = 2;\n" }, "new");
    expect(await scan()).toEqual([]);
  });
  test("mvpb push refuses before any network call and says what to do", async () => {
    commit({ "app.ts": `const k = "${STRIPE}";\n` });
    g("remote", "add", "origin", "https://example.invalid/x/y.git");
    const r = await pushBranch({ repoDir: dir, store: new MemoryTokenStore() });
    expect(r.ok).toBe(false);
    expect(r.output).toContain("Not pushed: 1 possible secret");
    expect(r.output).toContain("revoke it");
    expect(r.output).not.toContain(STRIPE);
  });
});

describe("few false alarms: a blocked push that is not a leak teaches people to turn it off", () => {
  test("a test database on localhost or a compose service is fine", async () => {
    commit({ "ci.yml": "url: postgres://postgres:postgres@localhost:5432/app\nalt: postgres://app:secret123@db:5432/app\n", "mvpb.json": '{"x":"mysql://root:hunter22@127.0.0.1/db"}\n' });
    expect(await scan()).toEqual([]);
  });
  test("a password to a real host is blocked", async () => {
    commit({ "cfg.ts": 'const u = "postgres://app:Xy7kQ9vLm2@prod-db.example-cloud.com:5432/app";\n' });
    expect((await scan()).map((x) => x.kind)).toEqual(["password in a URL"]);
  });
  test("a ${VARIABLE} or password= form field is not a leak", async () => {
    commit({ "a.ts": 'const u = "postgres://app:${DB_PASSWORD}@prod-db.example-cloud.com/app"; // password=hunter2\n' });
    expect(await scan()).toEqual([]);
  });
});
