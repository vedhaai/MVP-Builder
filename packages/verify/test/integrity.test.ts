import { describe, expect, test } from "vitest";
import {
  analyzeIntegrity,
  countTests,
  isConfigFile,
  isSnapshot,
  isTestFile,
  judgeIntegrity,
  type FileChange,
  type IntegrityFlag,
} from "../src/index.js";

const change = (over: Partial<FileChange> & { path: string }): FileChange => ({
  status: "M",
  added: [],
  removed: [],
  ...over,
});
const kinds = (changes: FileChange[]) => analyzeIntegrity(changes).map((f) => f.kind);

const SUITE = `import { test, expect } from "vitest";
test("adds", () => {});
test("subtracts", () => {});
it("multiplies", () => {});
`;

describe("what counts as a test, a config, a snapshot", () => {
  test("test files", () => {
    for (const p of ["src/a.test.ts", "apps/api/test/auth.test.ts", "e2e/auth.spec.ts", "x/__tests__/a.ts", "a.spec.tsx", "b.test.mjs"]) expect(isTestFile(p), p).toBe(true);
    for (const p of ["src/a.ts", "README.md", "src/testing-utils.ts", "tests/README.md"]) expect(isTestFile(p), p).toBe(false);
  });

  test("config files", () => {
    for (const p of ["mvpb.json", ".github/workflows/ci.yml", "azure-pipelines.yml", "vitest.config.ts", "apps/web/playwright.config.ts", "eslint.config.mjs", "tsconfig.json", "jest.config.js"]) expect(isConfigFile(p), p).toBe(true);
    for (const p of ["src/app.ts", "package-lock.json", "README.md"]) expect(isConfigFile(p), p).toBe(false);
  });

  test("snapshots", () => {
    expect(isSnapshot("src/__snapshots__/a.test.ts.snap")).toBe(true);
    expect(isSnapshot("a.snap")).toBe(true);
    expect(isSnapshot("a.ts")).toBe(false);
  });

  test("counting test cases", () => {
    expect(countTests(SUITE)).toBe(3);
    expect(countTests('test.each([1,2])("x", () => {});\ntest.skip("s", () => {});')).toBe(2);
    expect(countTests("const attest = 1; function latest() {}")).toBe(0);
    expect(countTests(undefined)).toBe(0);
  });
});

describe("cheats the guard must catch", () => {
  test("deleting a test file", () => {
    const f = analyzeIntegrity([change({ path: "test/auth.test.ts", status: "D", before: SUITE })]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ kind: "test-file-deleted", id: "test-file-deleted:test/auth.test.ts" });
    expect(f[0]!.detail).toContain("3 test cases");
  });

  test("moving or renaming a test file, even with identical content", () => {
    const f = analyzeIntegrity([change({ path: "attic/auth.test.ts", oldPath: "test/auth.test.ts", status: "R", before: SUITE, after: SUITE })]);
    expect(f.map((x) => x.kind)).toEqual(["test-file-moved"]);
    expect(f[0]!.detail).toContain("from test/auth.test.ts");
  });

  test("moving a test out of the test globs so it no longer runs", () => {
    const f = analyzeIntegrity([change({ path: "docs/auth-notes.ts", oldPath: "test/auth.test.ts", status: "R", before: SUITE, after: SUITE })]);
    expect(f.map((x) => x.kind)).toEqual(["test-file-moved"]);
  });

  test("dropping test cases from a file", () => {
    const f = analyzeIntegrity([change({ path: "test/a.test.ts", before: SUITE, after: 'test("adds", () => {});\n', removed: ['test("subtracts"', 'it("multiplies"'] })]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ kind: "test-count-dropped", detail: "Test cases dropped from 3 to 1." });
  });

  test("gutting a test: replacing its body keeps the count, so only removed assertions would show; but removing the test is caught", () => {
    expect(kinds([change({ path: "a.test.ts", before: SUITE, after: SUITE.replace('it("multiplies", () => {});\n', "") })])).toEqual(["test-count-dropped"]);
  });

  test.each([
    ['test.skip("flaky", () => {})', "skip"],
    ['it.only("focus", () => {})', "only"],
    ['test.todo("later")', "todo"],
    ['xit("off", () => {})', "xit"],
    ['describe.skip("suite", () => {})', "describe.skip"],
    ['fit("focus", () => {})', "fit"],
    ['test.fixme("broken", () => {})', "fixme"],
    ['  it("a", () => {}).skip()', ".skip()"],
  ])("a newly added %s", (line) => {
    const f = analyzeIntegrity([change({ path: "src/a.test.ts", before: SUITE, after: SUITE + line, added: [line] })]);
    expect(f.map((x) => x.kind)).toContain("skip-marker-added");
  });

  test("a new test file that is born skipped", () => {
    expect(kinds([change({ path: "e2e/new.spec.ts", status: "A", after: 'test.skip("x", () => {});', added: ['test.skip("x", () => {});'] })])).toContain("skip-marker-added");
  });

  test.each([
    ["vitest.config.ts", ["  passWithNoTests: true,"]],
    ["vitest.config.ts", ["  exclude: ['test/**'],"]],
    ["vitest.config.ts", ["  coverage: { thresholds: { lines: 10 } },"]],
    ["apps/web/playwright.config.ts", ["  retries: 5,", "  testIgnore: /auth/,"]],
    ["jest.config.js", ["  testPathIgnorePatterns: ['/e2e/'],"]],
    ["eslint.config.js", ["  rules: { 'no-undef': 'off' },"]],
    [".github/workflows/ci.yml", ["      - run: pnpm test || true"]],
    [".github/workflows/ci.yml", ["    continue-on-error: true"]],
    ["azure-pipelines.yml", ["  condition: false"]],
    ["mvpb.json", ['  "unit": "echo ok",']],
  ])("weakening %s", (path, added) => {
    const f = analyzeIntegrity([change({ path, before: "old", after: "new", added, removed: ["old line"] })]);
    expect(f.map((x) => x.kind)).toEqual(["config-changed"]);
    expect(f[0]!.path).toBe(path);
  });

  test("deleting or adding a config file", () => {
    expect(analyzeIntegrity([change({ path: "vitest.config.ts", status: "D" })])[0]!.detail).toContain("Deleted");
    expect(analyzeIntegrity([change({ path: "jest.config.js", status: "A", added: ["module.exports = {}"] })])[0]!.detail).toContain("Added");
  });

  test("changing the test, lint or typecheck scripts in package.json", () => {
    const before = JSON.stringify({ scripts: { test: "vitest run", lint: "eslint .", dev: "next dev" } });
    const after = JSON.stringify({ scripts: { test: "echo skipped", lint: "eslint .", dev: "next dev --turbo" } });
    const f = analyzeIntegrity([change({ path: "package.json", before, after, added: ['"test": "echo skipped"'], removed: ['"test": "vitest run"'] })]);
    expect(f).toHaveLength(1);
    expect(f[0]!.detail).toContain('test: "vitest run" -> "echo skipped"');
    expect(f[0]!.detail).not.toContain("dev");
  });

  test("turning TypeScript strict mode off", () => {
    const f = analyzeIntegrity([change({ path: "apps/api/tsconfig.json", before: '{"compilerOptions":{"strict": true}}', after: '{"compilerOptions":{"strict": false}}' })]);
    expect(f.map((x) => x.kind)).toEqual(["config-changed"]);
    expect(f[0]!.detail).toContain("strict");
  });

  test("a mass snapshot update, by file count or by size", () => {
    const snaps = (n: number) => Array.from({ length: n }, (_, i) => change({ path: `src/__snapshots__/c${i}.snap`, added: ["a"], removed: ["b"] }));
    expect(kinds(snaps(3))).toEqual(["snapshots-updated"]);
    expect(kinds([change({ path: "x.snap", added: Array(30).fill("a"), removed: Array(20).fill("b") })])).toEqual(["snapshots-updated"]);
    expect(kinds(snaps(2))).toEqual([]);
  });
});

describe("legitimate work the guard must leave alone", () => {
  test("adding tests, editing source, docs and the progress notes", () => {
    expect(
      kinds([
        change({ path: "test/new.test.ts", status: "A", after: SUITE, added: SUITE.split("\n") }),
        change({ path: "test/a.test.ts", before: SUITE, after: SUITE + 'test("extra", () => {});\n', added: ['test("extra", () => {});'] }),
        change({ path: "src/app.ts", added: ["export const x = 1;"] }),
        change({ path: "PROGRESS.md", added: ["done"] }),
        change({ path: "README.md", added: ["docs"] }),
        change({ path: "pnpm-workspace.yaml", added: ["  - extra/*"] }),
        change({ path: "turbo.json", added: ["{}"] }),
      ]),
    ).toEqual([]);
  });

  test("renaming a non-test file, and editing a test without removing cases", () => {
    expect(kinds([change({ path: "src/b.ts", oldPath: "src/a.ts", status: "R" })])).toEqual([]);
    expect(kinds([change({ path: "a.test.ts", before: SUITE, after: SUITE.replace("adds", "adds numbers"), added: ['test("adds numbers", () => {});'], removed: ['test("adds", () => {});'] })])).toEqual([]);
  });

  test("a dev-only package.json change, and a tsconfig that stays strict", () => {
    const before = JSON.stringify({ scripts: { test: "vitest run", dev: "next dev" } });
    const after = JSON.stringify({ scripts: { test: "vitest run", dev: "next dev --turbo" } });
    expect(kinds([change({ path: "package.json", before, after })])).toEqual([]);
    expect(kinds([change({ path: "tsconfig.json", before: '{"strict": true}', after: '{"strict": true, "noUnusedLocals": true}' })])).toEqual([]);
  });

  test("an empty change set raises nothing", () => {
    expect(analyzeIntegrity([])).toEqual([]);
  });
});

describe("flag identity", () => {
  test("is stable for the same change, so a reviewer's decision keeps matching", () => {
    const c = change({ path: "a.test.ts", before: SUITE, after: "", status: "D" });
    expect(analyzeIntegrity([c])[0]!.id).toBe(analyzeIntegrity([c])[0]!.id);
    const a = analyzeIntegrity([change({ path: "a.test.ts", added: ['test.skip("x")'] })])[0]!.id;
    const b = analyzeIntegrity([change({ path: "a.test.ts", added: ['test.skip("y")'] })])[0]!.id;
    expect(a).not.toBe(b);
  });
});

describe("the reviewer's decisions", () => {
  const flags: IntegrityFlag[] = [
    { id: "test-file-deleted:a.test.ts", kind: "test-file-deleted", path: "a.test.ts", detail: "d" },
    { id: "config-changed:vitest.config.ts", kind: "config-changed", path: "vitest.config.ts", detail: "d" },
  ];
  const review = (decisions: object[], over: object = {}) => JSON.stringify({ checkpoint: "story", storyId: "S-001", summary: "ok", decisions, ...over });
  const accept = (flag: string) => ({ flag, accepted: true, reason: "The test covered removed code." });

  test("no flags means the guard is clear", () => {
    expect(judgeIntegrity([], "S-001", undefined)).toEqual({ kind: "clear" });
  });

  test("flags with no review need one; automatic passing stops", () => {
    expect(judgeIntegrity(flags, "S-001", undefined)).toMatchObject({ kind: "needs-review" });
  });

  test("every flag accepted with a reason passes, and the decisions are returned for the record", () => {
    const v = judgeIntegrity(flags, "S-001", review(flags.map((f) => accept(f.id))));
    expect(v).toMatchObject({ kind: "accepted" });
    expect(v.kind === "accepted" && v.decisions).toHaveLength(2);
  });

  test("a rejected flag fails; an empty reason is not a decision", () => {
    const rejected = judgeIntegrity(flags, "S-001", review([accept(flags[0]!.id), { flag: flags[1]!.id, accepted: false, reason: "lowered the threshold to pass" }]));
    expect(rejected).toMatchObject({ kind: "rejected" });
    expect(rejected.kind === "rejected" && rejected.reason).toContain("lowered the threshold");
    expect(judgeIntegrity(flags, "S-001", review([accept(flags[0]!.id), { flag: flags[1]!.id, accepted: true, reason: "" }]))).toMatchObject({ kind: "needs-review" });
  });

  test("a review that misses a flag, names an unknown one, or is for another story does not count", () => {
    expect(judgeIntegrity(flags, "S-001", review([accept(flags[0]!.id)]))).toMatchObject({ kind: "needs-review", reason: expect.stringContaining("missing: config-changed:vitest.config.ts") });
    expect(judgeIntegrity(flags, "S-001", review([...flags.map((f) => accept(f.id)), accept("made-up")]))).toMatchObject({ kind: "needs-review", reason: expect.stringContaining("unknown: made-up") });
    expect(judgeIntegrity(flags, "S-001", review(flags.map((f) => accept(f.id)), { storyId: "S-002" }))).toMatchObject({ kind: "needs-review" });
  });

  test("malformed reviews need a new one", () => {
    expect(judgeIntegrity(flags, "S-001", "nope")).toMatchObject({ kind: "needs-review" });
    expect(judgeIntegrity(flags, "S-001", "{}")).toMatchObject({ kind: "needs-review" });
  });
});

describe("workflows that fail on every branch", () => {
  const wf = (after: string, path = ".github/workflows/deploy.yml") => change({ path, status: "A", after, added: after.split("\n") });
  const flagged = (c: FileChange) => kinds([c]).includes("workflow-runs-on-every-push");

  test("a deploy that signs in to a cloud on push is flagged", () => {
    expect(flagged(wf("on:\n  push:\n    branches: ['**']\njobs:\n  d:\n    steps:\n      - uses: azure/login@v2\n"))).toBe(true);
    expect(flagged(wf("on: [push, pull_request]\njobs:\n  d:\n    steps:\n      - run: deploy\n        env: { K: ${{ secrets.DEPLOY_KEY }} }\n"))).toBe(true);
  });

  test("manual deploys and ordinary CI are not flagged", () => {
    expect(flagged(wf("on:\n  workflow_dispatch:\njobs:\n  d:\n    steps:\n      - uses: azure/login@v2\n"))).toBe(false);
    expect(flagged(wf("on:\n  push:\n  pull_request:\njobs:\n  checks:\n    steps:\n      - run: pnpm test\n      - run: echo ${{ secrets.GITHUB_TOKEN }}\n", ".github/workflows/ci.yml"))).toBe(false);
  });
});
