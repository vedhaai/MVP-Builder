import { describe, expect, test } from "vitest";
import { validateCredentials } from "./validate";

describe("validateCredentials", () => {
  test("accepts a valid email and password", () => {
    expect(validateCredentials("ada@example.com", "correct horse")).toEqual({});
  });

  test("flags a bad email", () => {
    expect(validateCredentials("nope", "correct horse").email).toBeTruthy();
    expect(validateCredentials("a b@c.co", "correct horse").email).toBeTruthy();
  });

  test("flags a short password", () => {
    expect(validateCredentials("ada@example.com", "short").password).toBeTruthy();
  });

  test("trims the email before checking", () => {
    expect(validateCredentials("  ada@example.com ", "correct horse")).toEqual({});
  });
});
