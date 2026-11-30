import { describe, expect, test } from "vitest";
import { countTests, isConfigFile, isTestFile, parseJunitXml, parseMvpbConfig, parseReport } from "../src/index.js";

const pytestXml = (attrs: string) =>
  `<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" ${attrs} time="0.4"><testcase classname="tests.test_auth" name="a"/></testsuite></testsuites>`;

describe("junit-xml reports (pytest)", () => {
  test("counts passed, failed (failures and errors) and skipped from the testsuite", () => {
    expect(parseJunitXml(pytestXml('errors="1" failures="2" skipped="1" tests="9"'))).toEqual({
      total: 9,
      passed: 5,
      failed: 3,
      skipped: 1,
    });
  });

  test("an empty or unreadable report counts as no tests", () => {
    expect(parseJunitXml("").total).toBe(0);
    expect(parseJunitXml("<html>").total).toBe(0);
  });

  test("is accepted by mvpb.json and by parseReport", () => {
    const { config, errors } = parseMvpbConfig(
      JSON.stringify({
        version: 1,
        install: "i",
        lint: "l",
        typecheck: "t",
        unit: { command: "u", reports: [{ format: "junit-xml", path: "r.xml" }] },
      }),
    );
    expect(errors).toEqual([]);
    const spec = config!.unit.reports[0]!;
    expect(parseReport(spec, pytestXml('errors="0" failures="0" skipped="0" tests="3"')).passed).toBe(3);
  });
});

describe("python test files", () => {
  test("test files and test config are recognised", () => {
    expect(isTestFile("apps/api/tests/test_auth.py")).toBe(true);
    expect(isTestFile("api/accounts/test_views.py")).toBe(true);
    expect(isTestFile("apps/api/tests/conftest.py")).toBe(true);
    expect(isTestFile("apps/api/accounts/views.py")).toBe(false);
    expect(isConfigFile("apps/api/pyproject.toml")).toBe(true);
  });

  test("test functions are counted", () => {
    expect(countTests("def test_a() -> None:\n    pass\n\nasync def test_b():\n    pass\n\ndef helper():\n    pass\n")).toBe(2);
  });
});
