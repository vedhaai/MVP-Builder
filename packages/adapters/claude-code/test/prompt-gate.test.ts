import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { COMMON_RULES } from "@mvpb/roles";

// Files the CLI's production gate requires (packages/core/src/production.ts). If the gate starts
// requiring a new file, the role prompt must tell the coder to create it, or builds can never finish.
const gateSource = readFileSync(new URL("../../../core/src/production.ts", import.meta.url), "utf8");

describe("role prompt matches the production gate", () => {
  test("every doc the gate requires is named in the prompt", () => {
    const docs = [...gateSource.matchAll(/docs\.push\("([\w-]+\.md)"\)|const docs = \[([^\]]+)\]/g)]
      .flatMap((m) => (m[1] ? [m[1]] : [...m[2]!.matchAll(/"([\w-]+\.md)"/g)].map((x) => x[1]!)));
    expect(docs.length).toBeGreaterThanOrEqual(4);
    for (const d of docs) expect(COMMON_RULES, d).toContain(d);
  });

  test("infrastructure files the gate requires are named in the prompt", () => {
    for (const f of ["Dockerfile", "docker-compose.yml", "infra/", ".github/workflows"]) {
      expect(gateSource, f).toContain(f);
      expect(COMMON_RULES, f).toContain(f);
    }
  });
});
