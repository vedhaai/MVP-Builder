import { expect, test } from "vitest";
import { decodeText, exampleFor, parsePlan, parseSpec, schemaHint } from "../src/index.js";

const utf16le = (s: string, bom = true) => {
  const body = Buffer.from(s, "utf16le");
  return bom ? Buffer.concat([Buffer.from([0xff, 0xfe]), body]) : body;
};

test("decodeText reads UTF-8, UTF-8 with BOM and UTF-16 (with or without BOM) as the same text", () => {
  const text = '{"name": "Café", "n": 1}';
  expect(decodeText(Buffer.from(text, "utf8"))).toBe(text);
  expect(decodeText(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]))).toBe(text);
  expect(decodeText(utf16le(text))).toBe(text);
  expect(decodeText(utf16le(text, false))).toBe(text);
  const be = Buffer.from(utf16le(text, false)).swap16();
  expect(decodeText(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toBe(text);
});

test("decodeText leaves plain UTF-8 with non-ASCII text and tiny inputs alone", () => {
  expect(decodeText(Buffer.from("héllo wörld ✓", "utf8"))).toBe("héllo wörld ✓");
  expect(decodeText(Buffer.from("", "utf8"))).toBe("");
  expect(decodeText(Buffer.from("ab", "utf8"))).toBe("ab");
});

test("a spec saved as UTF-16 parses once decoded", () => {
  const json = JSON.stringify(exampleFor("product-spec"));
  expect(parseSpec(json).errors).toEqual([]);
  expect(parseSpec(decodeText(utf16le(json))).errors).toEqual([]);
});

test("the examples are valid and consistent with each other", () => {
  const spec = parseSpec(JSON.stringify(exampleFor("product-spec")));
  expect(spec.errors).toEqual([]);
  expect(parsePlan(JSON.stringify(exampleFor("plan")), spec.spec!).errors).toEqual([]);
});

test("schemaHint names the example command for the file", () => {
  expect(schemaHint("plan")).toContain("mvpb schema plan --example");
  expect(schemaHint("product-spec")).toContain("file tool");
});
