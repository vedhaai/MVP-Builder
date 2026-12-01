import { describe, expect, test } from "vitest";
import { READINESS_AREAS, parseReadiness } from "../src/readiness.js";

const area = (name: string, over: object = {}) => ({
  area: name,
  status: "pass",
  summary: `Checked ${name} against the code and CI results.`,
  findings: [],
  ...over,
});
const all = (over: Record<string, object> = {}) => ({ areas: READINESS_AREAS.map((a) => area(a, over[a])) });

describe("production readiness gate", () => {
  test("accepts a report where every area passes", () => {
    expect(parseReadiness(JSON.stringify(all())).errors).toEqual([]);
  });

  test("every area must be reviewed", () => {
    const r = all();
    r.areas.pop();
    expect(parseReadiness(JSON.stringify(r)).errors).toContain('missing area "infrastructure"');
  });

  test("refuses a build with an open critical finding and says it is not production ready", () => {
    const bad = all({
      security: { status: "fail", findings: [{ severity: "critical", message: "no rate limit on login", fix: "add a limiter" }] },
    });
    const { errors } = parseReadiness(JSON.stringify(bad));
    expect(errors.join(" ")).toContain("not production ready: security");
  });

  test("a pass cannot hide an open critical finding, and a fix is required", () => {
    const hidden = all({ security: { findings: [{ severity: "critical", message: "SQL built from input" }] } });
    const e = parseReadiness(JSON.stringify(hidden)).errors.join(" ");
    expect(e).toContain("cannot pass with open critical findings");
    expect(e).toContain('needs a "fix"');
  });

  test("a resolved critical finding no longer blocks a pass", () => {
    const ok = all({ security: { findings: [{ severity: "critical", message: "x", fix: "y", resolved: true }] } });
    expect(parseReadiness(JSON.stringify(ok)).errors).toEqual([]);
  });
});
